"""Offline safety and graph checks; never opens a database connection."""

import copy
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts" / "database"
sys.path.insert(0, str(SCRIPTS))
import database_seed as seed


def load_importer():
    spec = importlib.util.spec_from_file_location("frontend_mock_importer", SCRIPTS / "import-frontend-mocks.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def fixture():
    return seed.build_dataset([
        {"id": "tuan-kiet", "name": "Synthetic Admin", "role": "Goalkeeper", "team": "Management"},
        {"id": "sample-member", "name": "Synthetic Member", "role": "Club Admin", "team": "First Team"},
    ])


class SeedUnitTests(unittest.TestCase):
    def test_stable_mapping_roles_and_empty_teams(self):
        data = fixture()
        self.assertEqual(data, fixture())
        self.assertEqual(8, len(data["teams"]))
        self.assertEqual("management", data["members"][0]["teamId"])
        self.assertEqual(["club_admin", "member"], [a["role"] for a in data["accounts"]])
        self.assertEqual(["Goalkeeper", "Club Admin"], [m["role"] for m in data["members"]])
        self.assertEqual("account-tuan-kiet", data["accounts"][0]["id"])

    def test_real_synthetic_export_has_valid_graph(self):
        data = seed.build_dataset()
        self.assertEqual(30, len(data["members"]))
        self.assertEqual(30, len(data["accounts"]))
        self.assertEqual(8, len(data["teams"]))

    def test_safe_target_variants(self):
        for uri in ("mongodb://127.0.0.1:27017", "mongodb://localhost/seed_local", "mongodb://[::1]:27017/"):
            with self.subTest(uri=uri):
                seed.validate_local_target(uri, "seed_local")

    def test_unsafe_target_rejected_before_client_for_both_commands(self):
        importer = load_importer()
        invalid = [
            ("mongodb://remote.example", "seed_local"),
            ("mongodb+srv://localhost", "seed_local"),
            ("mongodb://127.0.0.1,remote.example", "seed_local"),
            ("mongodb://127.0.0.1:27017,remote.example:27017", "seed_local"),
            ("mongodb://127.0.0.1/?replicaSet=remote", "seed_local"),
            ("mongodb://localhost/?directConnection=false", "seed_local"),
            ("mongodb://localhost/#fragment", "seed_local"),
            ("mongodb://localhost:bad", "seed_local"),
            ("mongodb://[broken", "seed_local"),
            ("mongodb://localhost/production", "seed_local"),
            ("mongodb://localhost", "production"),
            ("mongodb://localhost", "bad/name_local"),
            ("", "seed_local"),
        ]
        with patch("pymongo.MongoClient") as client:
            for uri, name in invalid:
                for command in (seed.seed_database, importer.import_sources):
                    with self.subTest(uri=uri, command=command.__name__):
                        with self.assertRaises(seed.SeedError):
                            command(uri, name)
            client.assert_not_called()

    def test_invalid_graph_fails_before_connect(self):
        def change(data, case):
            if case == "duplicate member":
                data["members"].append(copy.deepcopy(data["members"][0]))
            elif case == "duplicate team":
                data["teams"].append(copy.deepcopy(data["teams"][0]))
            elif case == "duplicate account":
                data["accounts"].append(copy.deepcopy(data["accounts"][0]))
            elif case == "account role":
                data["accounts"][0]["role"] = "owner"
            elif case == "orphan account":
                data["accounts"][0]["memberId"] = "missing"
            elif case == "orphan member":
                data["members"][0]["teamId"] = "missing"
            elif case == "team label":
                data["members"][0]["team"] = "Other"
            elif case == "account link collision":
                data["accounts"][1]["memberId"] = data["accounts"][0]["memberId"]
            elif case == "ownership":
                data["members"][0]["_mockImport"]["source"] = "other"
            elif case == "required field":
                data["members"][0]["name"] = ""
            else:
                data["members"][0]["mockId"] = "changed"
        cases = ("duplicate member", "duplicate team", "duplicate account", "account role",
                 "orphan account", "orphan member", "team label", "account link collision",
                 "ownership", "required field", "mock id")
        with patch("pymongo.MongoClient") as client:
            for case in cases:
                data = fixture()
                change(data, case)
                with self.subTest(case=case), self.assertRaises(seed.SeedError):
                    seed.seed_database("mongodb://127.0.0.1", "seed_local", data)
            client.assert_not_called()

    def test_unknown_team_rejected_and_input_preserved(self):
        members = [{"id": "example", "name": "Synthetic", "role": "Coach", "team": "Unknown"}]
        original = copy.deepcopy(members)
        with self.assertRaises(seed.SeedError):
            seed.build_dataset(members)
        self.assertEqual(original, members)

    def test_malformed_export_rejected(self):
        for members in ({"id": "unexpected"}, [None], ["member"]):
            with self.subTest(members=members), self.assertRaises(seed.SeedError):
                seed.build_dataset(members)

    def test_cli_safety_errors_do_not_leak_uri_and_dry_run_ignores_target(self):
        environment = {**os.environ, "DATABASE_ENABLED": "true",
                       "DATABASE_URI": "mongodb://user:sentinel-secret@remote.example",
                       "DATABASE_NAME": "production"}
        for script in ("seed-local.py", "import-frontend-mocks.py"):
            with self.subTest(script=script):
                result = subprocess.run([sys.executable, str(SCRIPTS / script)], env=environment,
                                        capture_output=True, text=True, timeout=10)
                self.assertNotEqual(0, result.returncode)
                self.assertNotIn("sentinel-secret", result.stdout + result.stderr)
                self.assertNotIn("remote.example", result.stdout + result.stderr)
                dry_run = subprocess.run([sys.executable, str(SCRIPTS / script), "--dry-run"],
                                         env=environment, capture_output=True, text=True, timeout=10)
                self.assertEqual(0, dry_run.returncode, dry_run.stderr)
                disabled = subprocess.run([sys.executable, str(SCRIPTS / script)],
                                          env={**environment, "DATABASE_ENABLED": "false"},
                                          capture_output=True, text=True, timeout=10)
                self.assertNotEqual(0, disabled.returncode)
                self.assertIn("DATABASE_ENABLED", disabled.stderr)


if __name__ == "__main__":
    unittest.main()
