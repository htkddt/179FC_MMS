"""Guarded manual-account provisioning; never creates a permanent test login."""

import os
from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import secrets
import subprocess
import sys
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "database"))
import database_seed as seed
module_path = Path(__file__).resolve().parents[2] / "scripts/database/provision-jwt-local.py"
spec = importlib.util.spec_from_file_location("provision_jwt_local", module_path)
manual = importlib.util.module_from_spec(spec)
spec.loader.exec_module(manual)
from pymongo import MongoClient


class ProvisionGuards(unittest.TestCase):
    def test_cli_refuses_noninteractive_password_input_without_echo(self):
        private_input = secrets.token_hex(16)
        result = subprocess.run([sys.executable, str(module_path)], input=private_input,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(1, result.returncode)
        self.assertIn("Run interactively", result.stderr)
        self.assertNotIn(private_input, result.stdout + result.stderr)

    def test_rejects_unsafe_targets_and_passwords_before_connecting(self):
        with patch.object(manual, "MongoClient") as client:
            for uri, name in (
                ("mongodb+srv://remote.invalid", manual.DEFAULT_DATABASE),
                ("mongodb://remote.invalid", manual.DEFAULT_DATABASE),
                ("mongodb://127.0.0.1:27017", "179fc_mms_local"),
                ("mongodb://127.0.0.1:27017/?tls=false", manual.DEFAULT_DATABASE),
            ):
                with self.subTest(uri=uri, name=name), self.assertRaises(seed.SeedError):
                    manual.provision(uri, name, "Synthetic only")
            for password in (None, "", "a" * 1025, "\U0001f600" * 513):
                with self.subTest(length=len(password or "")), self.assertRaises(seed.SeedError):
                    manual.provision("mongodb://127.0.0.1:27017", manual.DEFAULT_DATABASE, password)
            client.assert_not_called()


@unittest.skipUnless(os.environ.get("RUN_DATABASE_TESTS") == "true", "Set RUN_DATABASE_TESTS=true explicitly")
class ProvisionMongoTests(unittest.TestCase):
    def setUp(self):
        self.uri = os.environ.get("DATABASE_TEST_URI", "mongodb://127.0.0.1:27017")
        self.name = "179fc_jwt_manual_" + uuid.uuid4().hex + "_local"
        manual.validate_target(self.uri, self.name)
        self.client = MongoClient(self.uri, directConnection=True, serverSelectionTimeoutMS=5000,
                                  socketTimeoutMS=5000)
        self.addCleanup(self.client.close)
        self.addCleanup(self.client.drop_database, self.name)
        self.db = self.client[self.name]

    def test_provisions_member_and_hash_compatible_with_node_and_rotates_explicitly(self):
        password = "  Synthetic \u00e9 " + secrets.token_hex(12) + "  "
        summary = manual.provision(self.uri, self.name, password)
        self.assertEqual("member", summary["role"])
        self.assertNotIn("passwordHash", summary)
        account = self.db.accounts.find_one({"id": manual.ACCOUNT_ID})
        self.assertEqual(1, self.db.accounts.count_documents({}))
        self.assertEqual(1, self.db.members.count_documents({"id": account["memberId"]}))
        # Only generated synthetic material enters the private child environment.
        backend = Path(__file__).resolve().parents[2] / "backend"
        result = subprocess.run([
            "node", "-e",
            "require('./dist/auth/password').verifyPassword(process.env.SYNTHETIC_PASSWORD, "
            "process.env.SYNTHETIC_HASH).then(ok => { if (!ok) process.exitCode = 1; })",
        ], cwd=backend, env={**os.environ, "SYNTHETIC_PASSWORD": password,
                             "SYNTHETIC_HASH": account["passwordHash"]},
            capture_output=True, text=True, timeout=15)
        self.assertEqual(0, result.returncode, "Node must verify the Python-provisioned synthetic hash; build backend first")
        self.assertEqual("", result.stdout)
        now = datetime.now(timezone.utc)
        session_id = str(uuid.uuid4())
        self.db.refresh_sessions.insert_one({
            "_id": session_id, "accountId": manual.ACCOUNT_ID, "currentHash": "a" * 64,
            "usedHashes": [], "rotations": 0, "createdAt": now,
            "expiresAt": now + timedelta(days=7), "revokedAt": None,
        })
        manual.provision(self.uri, self.name, "Rotated " + password)
        updated = self.db.accounts.find_one({"id": manual.ACCOUNT_ID})
        self.assertEqual(account["_id"], updated["_id"])
        self.assertNotEqual(account["passwordHash"], updated["passwordHash"])
        self.assertIsNotNone(self.db.refresh_sessions.find_one({"_id": session_id})["revokedAt"])

    def test_refuses_unrelated_sessions_before_credential_changes(self):
        manual.provision(self.uri, self.name, "Synthetic only")
        account = self.db.accounts.find_one({"id": manual.ACCOUNT_ID})
        now = datetime.now(timezone.utc)
        self.db.refresh_sessions.insert_one({
            "_id": str(uuid.uuid4()), "accountId": "unrelated-account", "currentHash": "b" * 64,
            "usedHashes": [], "rotations": 0, "createdAt": now,
            "expiresAt": now + timedelta(days=7), "revokedAt": None,
        })
        with self.assertRaises(seed.SeedError):
            manual.provision(self.uri, self.name, "Rotated synthetic only")
        self.assertEqual(account, self.db.accounts.find_one({"id": manual.ACCOUNT_ID}))

    def test_preserves_unrelated_records_before_any_schema_or_data_changes(self):
        self.db.members.insert_one({"id": "unrelated", "sentinel": "synthetic"})
        before = list(self.db.members.find())
        with self.assertRaises(seed.SeedError):
            manual.provision(self.uri, self.name, "Synthetic only")
        self.assertEqual(before, list(self.db.members.find()))
        self.assertEqual(["members"], self.db.list_collection_names())
