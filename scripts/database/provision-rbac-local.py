"""Provision four synthetic roles only in an isolated, loopback RBAC database."""

import argparse
from datetime import datetime, timezone
import getpass
import hashlib
import re
import secrets
import sys

from pymongo import MongoClient

import database_seed as seed

DEFAULT_DATABASE = "179fc_rbac_manual_local"


def validate_target(uri: str, name: str) -> None:
    seed.validate_local_target(uri, name)
    if not re.fullmatch(r"179fc_rbac_manual(?:_[a-z0-9]+)?_local", name):
        raise seed.SeedError("Use an isolated 179fc_rbac_manual[_tag]_local database.")


def provision(uri: str, name: str, passwords: dict) -> list[dict]:
    validate_target(uri, name)
    if not isinstance(passwords, dict) or set(passwords) != set(seed.ACCOUNT_ROLES):
        raise seed.SeedError("Supply private passwords for all four account roles.")
    if any(not isinstance(value, str) or not 1 <= len(value.encode("utf-16-le")) // 2 <= 1024
           for value in passwords.values()):
        raise seed.SeedError("Passwords must contain 1 to 1024 UTF-16 code units.")
    dataset = seed.build_dataset([
        {"id": f"rbac-{role}", "name": f"Synthetic {role}", "role": "Player", "team": "First Team"}
        for role in seed.ACCOUNT_ROLES
    ])
    for account, role in zip(dataset["accounts"], seed.ACCOUNT_ROLES):
        account["role"] = role
    # Refuse unrelated data before DDL/writes, including on reruns.
    with MongoClient(uri, directConnection=True, connectTimeoutMS=5000,
                     serverSelectionTimeoutMS=5000, socketTimeoutMS=5000) as client:
        database = client[name]
        account_ids = [account["id"] for account in dataset["accounts"]]
        for collection in database.list_collection_names():
            if collection == "refresh_sessions":
                if database[collection].count_documents({"accountId": {"$nin": account_ids}}, limit=1):
                    raise seed.SeedError("RBAC database contains unrelated sessions.")
                continue
            if collection not in dataset:
                raise seed.SeedError("RBAC database contains unrelated collections.")
            expected_ids = {document["id"] for document in dataset[collection]}
            records = list(database[collection].find({}, {"id": 1, "_localSeed": 1, "_mockImport": 1})
                           .limit(len(expected_ids) + 1))
            if len(records) > len(expected_ids) or any(
                record.get("id") not in expected_ids or not seed.is_owned(collection, record)
                for record in records
            ):
                raise seed.SeedError("RBAC database contains unrelated records.")
        credentials = {}
        for role, password in passwords.items():
            salt = secrets.token_bytes(16)
            derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=131072, r=8, p=1,
                                     dklen=64, maxmem=256 * 1024 * 1024)
            credentials[role] = f"scrypt$131072$8$1${salt.hex()}${derived.hex()}"
        seed.apply_dataset(database, dataset)
        for account in dataset["accounts"]:
            role = account["role"]
            database.accounts.update_one({"id": account["id"], **seed.owner_filter("accounts")},
                {"$set": {"loginIdentifiers": [f"rbac-{role}@example.invalid"], "passwordHash": credentials[role]}})
        database.refresh_sessions.update_many(
            {"accountId": {"$in": account_ids}, "revokedAt": None},
            {"$set": {"revokedAt": datetime.now(timezone.utc)}},
        )
    return [{"id": a["id"], "memberId": a["memberId"], "role": a["role"],
             "identifier": f"rbac-{a['role']}@example.invalid"} for a in dataset["accounts"]]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uri", default="mongodb://127.0.0.1:27017")
    parser.add_argument("--database", default=DEFAULT_DATABASE)
    args = parser.parse_args()
    validate_target(args.uri, args.database)
    if not sys.stdin.isatty():
        raise seed.SeedError("Run interactively with hidden password prompts.")
    passwords = {}
    for role in seed.ACCOUNT_ROLES:
        password = getpass.getpass(f"Private synthetic password for {role}: ")
        if password != getpass.getpass("Confirm password: "):
            raise seed.SeedError("Passwords do not match.")
        passwords[role] = password
    provision(args.uri, args.database, passwords)
    print("Provisioned four synthetic RBAC accounts in the isolated local database.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except seed.SeedError as error:
        print(f"RBAC provisioning failed: {error}", file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        print("RBAC provisioning failed; check local connectivity and schema without logging credentials.", file=sys.stderr)
        raise SystemExit(1)
