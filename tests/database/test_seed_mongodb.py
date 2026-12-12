"""Opt-in integration checks against disposable loopback MongoDB databases."""

import copy
import os
from pathlib import Path
import subprocess
import sys
import unittest
import uuid

from pymongo import MongoClient
from pymongo.errors import DuplicateKeyError, WriteError

from test_seed_unit import fixture, load_importer
import database_seed as seed


@unittest.skipUnless(os.environ.get("RUN_DATABASE_TESTS") == "true", "Set RUN_DATABASE_TESTS=true explicitly")
class SeedMongoTests(unittest.TestCase):
    def setUp(self):
        self.uri = os.environ.get("DATABASE_TEST_URI", "mongodb://127.0.0.1:27017")
        self.name = f"179fc_seed_test_{uuid.uuid4().hex}_local"
        seed.validate_local_target(self.uri, self.name)
        self.client = MongoClient(self.uri, directConnection=True, connectTimeoutMS=5000,
                                  serverSelectionTimeoutMS=5000, socketTimeoutMS=5000)
        self.addCleanup(self.client.close)
        self.client.admin.command("ping")
        # Only this generated UUID database can be dropped; DATABASE_NAME is never read.
        self.addCleanup(self.client.drop_database, self.name)
        self.db = self.client[self.name]

    def snapshot(self):
        return {name: list(self.db[name].find().sort("_id", 1)) for name in self.db.list_collection_names()}

    def test_repeat_seed_preserves_ids_outsiders_and_stale_records(self):
        for name in ("teams", "members", "accounts"):
            self.db[name].insert_one({"unrelated": "synthetic sentinel"})
        data = fixture()
        seed.seed_database(self.uri, self.name, data)
        before = self.snapshot()
        seed.seed_database(self.uri, self.name, data)
        self.assertEqual(before, self.snapshot())
        reduced = copy.deepcopy(data)
        reduced["accounts"].pop()
        reduced["members"].pop()
        seed.seed_database(self.uri, self.name, reduced)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(9, self.db.teams.count_documents({}))

    def test_empty_initializer_is_repeatable_and_refuses_to_touch_seeded_data(self):
        for _ in range(2):
            counts = seed.seed_database(self.uri, self.name, initialize_only=True)
            self.assertEqual({"teams": 0, "members": 0, "accounts": 0}, counts)
            self.assertEqual({"teams", "members", "accounts", "refresh_sessions"}, set(self.db.list_collection_names()))
            self.assertTrue(all(self.db[name].count_documents({}) == 0 for name in counts))
        seed.seed_database(self.uri, self.name, fixture())
        before = self.snapshot()
        with self.assertRaises(seed.SeedError):
            seed.seed_database(self.uri, self.name, initialize_only=True)
        self.assertEqual(before, self.snapshot())

    def test_seed_keeps_accounts_without_credentials_and_preserves_explicit_credentials(self):
        data = fixture()
        seed.seed_database(self.uri, self.name, data)
        account = self.db.accounts.find_one({"id": data["accounts"][0]["id"]})
        self.assertNotIn("passwordHash", account)
        self.assertNotIn("loginIdentifiers", account)
        credentials = {"loginIdentifiers": ["synthetic@example.invalid", "synthetic-user"],
                       "passwordHash": "scrypt$131072$8$1$" + "0" * 32 + "$" + "0" * 128}
        self.db.accounts.update_one({"_id": account["_id"]}, {"$set": credentials})
        seed.seed_database(self.uri, self.name, data)
        account = self.db.accounts.find_one({"_id": account["_id"]})
        for field, value in credentials.items():
            self.assertEqual(value, account[field])
        with self.assertRaises(DuplicateKeyError):
            self.db.accounts.update_one({"id": data["accounts"][1]["id"]},
                                        {"$set": {"loginIdentifiers": ["synthetic@example.invalid"]}})
        for invalid in ([], ["MixedCase"], ["same", "same"], ["has spaces"], ["trailing-newline\n"]):
            with self.subTest(invalid=invalid), self.assertRaises(WriteError):
                self.db.accounts.update_one({"_id": account["_id"]},
                                            {"$set": {"loginIdentifiers": invalid}})

    def test_empty_initializer_refuses_unrelated_existing_data_before_any_ddl(self):
        self.db.unrelated.insert_one({"sentinel": "synthetic"})
        before = self.snapshot()
        with self.assertRaises(seed.SeedError):
            seed.seed_database(self.uri, self.name, initialize_only=True)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(["unrelated"], self.db.list_collection_names())

    def test_legacy_imported_member_is_enriched_in_place(self):
        old = copy.deepcopy(fixture()["members"][0])
        del old["teamId"]
        identifier = self.db.members.insert_one(old).inserted_id
        seed.seed_database(self.uri, self.name, fixture())
        self.assertEqual("management", self.db.members.find_one({"_id": identifier})["teamId"])
        self.assertEqual(2, self.db.members.count_documents({}))

    def test_conflicting_unowned_id_or_account_link_stops_before_any_write(self):
        for name, document in (
            ("teams", {"id": "first-team", "name": "External synthetic team"}),
            ("members", {"id": "tuan-kiet", "name": "External synthetic member"}),
            ("accounts", {"id": "external", "memberId": "tuan-kiet", "role": "member"}),
        ):
            with self.subTest(collection=name):
                self.db[name].insert_one(document)
                before = self.snapshot()
                with self.assertRaises(seed.SeedError):
                    seed.seed_database(self.uri, self.name, fixture())
                self.assertEqual(before, self.snapshot())
                self.db[name].delete_many({})

    def test_mongo_validators_and_unique_indexes(self):
        seed.seed_database(self.uri, self.name, fixture())
        for collection, document in (
            ("accounts", {"id": "invalid", "memberId": "sample-member", "role": "owner"}),
            ("members", {"id": "invalid", "name": "Synthetic", "role": "Coach", "team": "Media"}),
            ("teams", {"id": 42, "name": "Synthetic"}),
        ):
            with self.subTest(collection=collection), self.assertRaises(WriteError) as caught:
                self.db[collection].insert_one(document)
            self.assertEqual(121, caught.exception.code)
        for name in ("accounts", "members", "teams"):
            duplicate = copy.deepcopy(fixture()[name][0])
            with self.subTest(collection=name), self.assertRaises(DuplicateKeyError):
                self.db[name].insert_one(duplicate)
        account = copy.deepcopy(fixture()["accounts"][0])
        account["id"] = "another-account"
        with self.assertRaises(DuplicateKeyError):
            self.db.accounts.insert_one(account)
        self.assertIn("member_team", self.db.members.index_information())

    def test_invalid_graph_has_no_database_side_effect(self):
        data = fixture()
        data["accounts"][0]["memberId"] = "orphan"
        with self.assertRaises(seed.SeedError):
            seed.seed_database(self.uri, self.name, data)
        self.assertEqual([], self.db.list_collection_names())

    def test_importer_and_seed_interoperate_in_both_orders(self):
        importer = load_importer()
        outsider = {"id": "external-member", "name": "Synthetic outsider", "role": "Coach",
                    "team": "Media", "teamId": "media"}
        self.db.members.insert_one(outsider.copy())
        seed.seed_database(self.uri, self.name)
        importer.import_sources(self.uri, self.name)
        before = self.snapshot()
        importer.import_sources(self.uri, self.name)
        seed.seed_database(self.uri, self.name)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(31, self.db.members.count_documents({}))
        self.assertEqual(30, self.db.accounts.count_documents({}))
        self.assertEqual(8, self.db.teams.count_documents({}))
        self.assertEqual("media", self.db.members.find_one({"id": "external-member"})["teamId"])

    def test_cli_seed_runs_twice_with_explicit_isolated_environment(self):
        root = Path(__file__).resolve().parents[2]
        environment = {**os.environ, "DATABASE_ENABLED": "true", "DATABASE_URI": self.uri,
                       "DATABASE_NAME": self.name}
        for _ in range(2):
            result = subprocess.run([sys.executable, str(root / "scripts/database/seed-local.py")],
                                    env=environment, capture_output=True, text=True, timeout=30)
            self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(30, self.db.accounts.count_documents({}))
        self.assertEqual(30, self.db.members.count_documents({}))


if __name__ == "__main__":
    unittest.main()
