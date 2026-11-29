"""Deploy guards and empty initialization; cloud clients are always mocked here."""

import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import MagicMock, patch

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts" / "database"
sys.path.insert(0, str(SCRIPTS))
import database_seed as seed

HOST = "cluster.example.mongodb.net"
URI = f"mongodb+srv://synthetic-user:sentinel-secret@{HOST}/?authSource=admin"
NAME = "179fc_mms_preview"


class DeploySeedTests(unittest.TestCase):
    def test_wrong_target_and_insecure_uri_fail_before_network(self):
        cases = [
            (URI, NAME, "another.example.mongodb.net", NAME),
            (URI, NAME, HOST, "another_database"),
            (URI, "179fc_mms_local", HOST, "179fc_mms_local"),
            (URI + "&tls=false", NAME, HOST, NAME),
            (URI + "&tls=false&tls=true", NAME, HOST, NAME),
            (URI + "&tlsAllowInvalidCertificates=true", NAME, HOST, NAME),
            (URI + "&tlsInsecure=true", NAME, HOST, NAME),
            (URI.replace(HOST, "127.0.0.1"), NAME, "127.0.0.1", NAME),
            (URI.replace(HOST, "<cluster>.mongodb.net"), NAME, "<cluster>.mongodb.net", NAME),
            (URI.replace("/?", "/another_database?"), NAME, HOST, NAME),
            (URI.replace("synthetic-user:sentinel-secret@", ""), NAME, HOST, NAME),
        ]
        with patch("pymongo.MongoClient") as client:
            for uri, name, host, expected in cases:
                with self.subTest(name=name, host=host), self.assertRaises(seed.SeedError):
                    seed.seed_database(uri, name, target="deploy", expected_host=host,
                                       expected_database=expected, initialize_only=True)
            client.assert_not_called()

    def test_production_synthetic_seed_is_refused_before_connect(self):
        with patch("pymongo.MongoClient") as client, self.assertRaises(seed.SeedError):
            seed.seed_database(URI, "179fc_mms", target="deploy", expected_host=HOST,
                               expected_database="179fc_mms")
        client.assert_not_called()

    def test_empty_deploy_uses_topology_discovery_and_no_document_writes(self):
        database = MagicMock()
        database.list_collection_names.return_value = ["members"]
        database.__getitem__.return_value.count_documents.return_value = 0
        with patch("pymongo.MongoClient") as client, patch.object(seed, "apply_dataset") as apply:
            client.return_value.__enter__.return_value.__getitem__.return_value = database
            seed.seed_database(URI, NAME, target="deploy", expected_host=HOST,
                               expected_database=NAME, initialize_only=True)
            self.assertNotIn("directConnection", client.call_args.kwargs)
            database.command.assert_called_once_with("ping")
            self.assertEqual({"teams": [], "members": [], "accounts": []}, apply.call_args.args[1])

    def test_nonempty_target_stops_before_schema_changes(self):
        database = MagicMock()
        database.list_collection_names.return_value = ["unrelated_collection"]
        database.__getitem__.return_value.count_documents.return_value = 1
        with patch("pymongo.MongoClient") as client, patch.object(seed, "apply_dataset") as apply:
            client.return_value.__enter__.return_value.__getitem__.return_value = database
            with self.assertRaises(seed.SeedError):
                seed.seed_database(URI, NAME, target="deploy", expected_host=HOST,
                                   expected_database=NAME, initialize_only=True)
            apply.assert_not_called()

    def test_deploy_cli_defaults_to_empty_and_dry_run_opens_no_connection(self):
        environment = {**os.environ, "DATABASE_ENABLED": "true", "DATABASE_URI": URI,
                       "DATABASE_NAME": NAME, "DATABASE_DEPLOY_HOST": HOST,
                       "DATABASE_DEPLOY_NAME": NAME}
        command = [sys.executable, str(SCRIPTS / "seed-local.py"), "--target", "deploy", "--dry-run"]
        result = subprocess.run(command, env=environment, capture_output=True, text=True, timeout=10)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertIn("members: 0", result.stdout)
        self.assertNotIn("sentinel-secret", result.stdout + result.stderr)
        bad = subprocess.run(command, env={**environment, "DATABASE_DEPLOY_NAME": "wrong"},
                             capture_output=True, text=True, timeout=10)
        self.assertNotEqual(0, bad.returncode)
        self.assertNotIn("sentinel-secret", bad.stdout + bad.stderr)
        self.assertNotIn(HOST, bad.stdout + bad.stderr)


if __name__ == "__main__":
    unittest.main()
