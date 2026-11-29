"""Validate or seed the synthetic account/member/team graph in local MongoDB."""

import argparse
import os
import sys

from database_seed import SeedError, build_dataset, load_local_environment, seed_database


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Validate without .env or MongoDB.")
    arguments = parser.parse_args()
    dataset = build_dataset()
    if arguments.dry_run:
        counts = {name: len(documents) for name, documents in dataset.items()}
    else:
        load_local_environment()
        if os.environ.get("DATABASE_ENABLED", "").strip().lower() != "true":
            raise SeedError("DATABASE_ENABLED must be true for local seeding.")
        counts = seed_database(os.environ.get("DATABASE_URI", "").strip(),
                               os.environ.get("DATABASE_NAME", "").strip(), dataset)
    for name, count in counts.items():
        print(f"{name}: {count}")
    print("Validated synthetic graph." if arguments.dry_run else "Seeded local synthetic graph.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SeedError as error:
        print(f"Local seed failed: {error}", file=sys.stderr)
        raise SystemExit(1)
