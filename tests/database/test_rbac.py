"""Four-role schema and isolated provisioning safeguards, with opt-in real MongoDB."""

import importlib.util
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import secrets
import sys
import unittest
import uuid
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts/database"
sys.path.insert(0, str(SCRIPTS))
import database_seed as seed
spec = importlib.util.spec_from_file_location("provision_rbac_local", SCRIPTS / "provision-rbac-local.py")
rbac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rbac)
migration_spec = importlib.util.spec_from_file_location("update_rbac_schema", SCRIPTS / "update-rbac-schema.py")
migration = importlib.util.module_from_spec(migration_spec)
migration_spec.loader.exec_module(migration)
from pymongo import MongoClient


class RbacGuards(unittest.TestCase):
    def test_four_role_schema_and_unchanged_legacy_seed(self):
        self.assertEqual(["club_admin", "coach", "media", "member"],
                         seed.schema_for("accounts")["$jsonSchema"]["properties"]["role"]["enum"])
        dataset = seed.build_dataset([
            {"id": "tuan-kiet", "name": "Synthetic", "role": "Coach", "team": "Management"},
            {"id": "test-member", "name": "Synthetic", "role": "Club Admin", "team": "Media"},
        ])
        self.assertEqual(["club_admin", "member"], [a["role"] for a in dataset["accounts"]])
        for role in seed.ACCOUNT_ROLES:
            dataset["accounts"][0]["role"] = role
            seed.validate_dataset(dataset)
        dataset["accounts"][0]["role"] = "admin"
        with self.assertRaises(seed.SeedError):
            seed.validate_dataset(dataset)

    def test_refuses_other_targets_or_invalid_passwords_before_connecting(self):
        passwords = {role: secrets.token_urlsafe(16) for role in seed.ACCOUNT_ROLES}
        with patch.object(rbac, "MongoClient") as client:
            for uri, name in [("mongodb+srv://remote.invalid", rbac.DEFAULT_DATABASE),
                              ("mongodb://127.0.0.1:27017", "179fc_mms_local"),
                              ("mongodb://remote.invalid", rbac.DEFAULT_DATABASE)]:
                with self.assertRaises(seed.SeedError):
                    rbac.provision(uri, name, passwords)
            for invalid in ({}, {**passwords, "admin": "bad"}, {**passwords, "coach": ""},
                            {**passwords, "coach": "\U0001f600" * 513}):
                with self.assertRaises(seed.SeedError):
                    rbac.provision("mongodb://127.0.0.1:27017", rbac.DEFAULT_DATABASE, invalid)
            client.assert_not_called()

    def test_schema_update_refuses_production_and_unconfirmed_preview_before_connecting(self):
        host = "rbac-fixture.mongodb.net"
        password = secrets.token_urlsafe(16)
        preview_uri = f"mongodb+srv://rbac-test:{password}@{host}/"
        with patch.object(migration, "MongoClient") as client:
            for options, message in [
                ({"uri": "mongodb://127.0.0.1", "name": "production"}, "local"),
                ({"uri": preview_uri, "name": "mms_preview", "target": "preview"},
                 "Deploy DATABASE_NAME must match DATABASE_DEPLOY_NAME"),
                ({"uri": preview_uri, "name": "mms", "target": "preview",
                  "expected_host": host, "expected_database": "mms"},
                 "RBAC schema updates require a confirmed _preview target"),
            ]:
                with self.subTest(database=options["name"]), self.assertRaisesRegex(seed.SeedError, message):
                    migration.update(**options)
            client.assert_not_called()


@unittest.skipUnless(os.environ.get("RUN_DATABASE_TESTS") == "true", "Set RUN_DATABASE_TESTS=true explicitly")
class RbacMongo(unittest.TestCase):
    def setUp(self):
        self.uri = os.environ.get("DATABASE_TEST_URI", "mongodb://127.0.0.1:27017")
        self.name = "179fc_rbac_manual_" + uuid.uuid4().hex + "_local"
        rbac.validate_target(self.uri, self.name)
        self.client = MongoClient(self.uri, directConnection=True, serverSelectionTimeoutMS=2000)
        self.addCleanup(self.client.close)
        self.addCleanup(self.client.drop_database, self.name)
        self.db = self.client[self.name]

    def test_provisions_four_roles_and_migrates_existing_validator_without_reseeding(self):
        passwords = {role: secrets.token_urlsafe(16) for role in seed.ACCOUNT_ROLES}
        summaries = rbac.provision(self.uri, self.name, passwords)
        self.assertEqual(set(seed.ACCOUNT_ROLES), {a["role"] for a in summaries})
        self.assertEqual(4, self.db.accounts.count_documents({}))
        original = list(self.db.accounts.find())
        old_schema = seed.schema_for("accounts")
        old_schema["$jsonSchema"]["properties"]["role"]["enum"] = ["club_admin", "member"]
        self.db.command("collMod", "accounts", validator=old_schema, validationLevel="strict", validationAction="error")
        migration.update(self.uri, self.name)
        self.assertEqual(original, list(self.db.accounts.find()))
        for role in seed.ACCOUNT_ROLES:
            self.db.accounts.update_one({"id": summaries[0]["id"]}, {"$set": {"role": role}})
        for invalid in ["admin", "owner", "Coach", None]:
            with self.assertRaises(Exception) as caught:
                self.db.accounts.update_one({"id": summaries[0]["id"]}, {"$set": {"role": invalid}})
            self.assertEqual(121, caught.exception.code)
        rbac.provision(self.uri, self.name, passwords)
        self.assertEqual(4, self.db.accounts.count_documents({}))
        self.assertEqual({a["_id"] for a in original}, {a["_id"] for a in self.db.accounts.find()})

    def test_refuses_unrelated_data_before_ddl(self):
        self.db.accounts.insert_one({"id": "unrelated", "role": "member"})
        original = list(self.db.accounts.find())
        with self.assertRaises(seed.SeedError):
            rbac.provision(self.uri, self.name, {role: secrets.token_urlsafe(16) for role in seed.ACCOUNT_ROLES})
        self.assertEqual(original, list(self.db.accounts.find()))
        self.assertEqual(["accounts"], self.db.list_collection_names())

    def session(self, account_id):
        return {"_id": str(uuid.uuid4()), "accountId": account_id, "currentHash": secrets.token_hex(32),
                "usedHashes": [], "rotations": 0, "createdAt": datetime.now(timezone.utc),
                "expiresAt": datetime.now(timezone.utc) + timedelta(hours=1), "revokedAt": None}

    def test_rerun_after_sign_in_revokes_only_fixture_sessions_and_keeps_family_records(self):
        passwords = {role: secrets.token_urlsafe(16) for role in seed.ACCOUNT_ROLES}
        summaries = rbac.provision(self.uri, self.name, passwords)
        for account in summaries:
            self.db.refresh_sessions.insert_one(self.session(account["id"]))
        before = list(self.db.refresh_sessions.find())
        rbac.provision(self.uri, self.name, passwords)
        after = list(self.db.refresh_sessions.find())
        self.assertEqual({s["_id"] for s in before}, {s["_id"] for s in after})
        for original, updated in zip(before, after):
            self.assertIsInstance(updated.pop("revokedAt"), datetime)
            original.pop("revokedAt")
            self.assertEqual(original, updated)
        indexes = {index["name"]: index for index in self.db.refresh_sessions.list_indexes()}
        self.assertEqual(0, indexes["refresh_session_expiry"]["expireAfterSeconds"])
        self.assertIn("refresh_session_account", indexes)

    def test_unrelated_sessions_refused_before_any_credential_or_schema_changes(self):
        passwords = {role: secrets.token_urlsafe(16) for role in seed.ACCOUNT_ROLES}
        rbac.provision(self.uri, self.name, passwords)
        self.db.refresh_sessions.insert_one(self.session("unrelated-account"))
        original = list(self.db.accounts.find())
        options = self.db.refresh_sessions.options()
        with self.assertRaisesRegex(seed.SeedError, "unrelated sessions"):
            rbac.provision(self.uri, self.name, passwords)
        self.assertEqual(original, list(self.db.accounts.find()))
        self.assertEqual(options, self.db.refresh_sessions.options())
        self.assertIsNone(self.db.refresh_sessions.find_one()["revokedAt"])

    def test_schema_update_rejects_invalid_existing_records_without_replacing_validator(self):
        self.db.create_collection("accounts", validator={"role": {"$type": "string"}})
        self.db.accounts.insert_one({"id": "invalid", "memberId": "synthetic", "role": "owner"})
        before = self.db.accounts.options()
        with self.assertRaises(seed.SeedError):
            migration.update(self.uri, self.name)
        self.assertEqual(before, self.db.accounts.options())
