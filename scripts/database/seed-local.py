"""Seed local synthetic data or initialize an empty, explicitly confirmed Atlas database."""

import argparse
import os
import sys
from pathlib import Path

from database_seed import (
    SeedError, build_dataset, load_local_environment, seed_database, validate_deploy_target,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Validate without connecting; local mode also ignores .env.")
    parser.add_argument("--target", choices=("local", "deploy"), default="local")
    parser.add_argument("--env-file", type=Path, help="Explicit environment file; process values take precedence.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--initialize-only", action="store_true", help="Create only empty schema/indexes; refuse a nonempty database.")
    mode.add_argument("--include-synthetic", action="store_true", help="Opt into synthetic data; deploy requires a _preview target.")
    arguments = parser.parse_args()
    initialize_only = arguments.initialize_only or (arguments.target == "deploy" and not arguments.include_synthetic)
    dataset = ({name: [] for name in ("teams", "members", "accounts")}
               if initialize_only else build_dataset())
    # Preserve offline local validation, even if the inherited environment is invalid.
    if arguments.target == "deploy" or not arguments.dry_run:
        if arguments.env_file:
            if not arguments.env_file.is_file():
                raise SeedError("The explicit environment file does not exist.")
            load_local_environment(arguments.env_file)
        elif arguments.target == "local":
            load_local_environment()
        if os.environ.get("DATABASE_ENABLED", "").strip().lower() != "true":
            raise SeedError("DATABASE_ENABLED must be true for database operations.")
    uri = os.environ.get("DATABASE_URI", "").strip()
    name = os.environ.get("DATABASE_NAME", "").strip()
    expected_host = os.environ.get("DATABASE_DEPLOY_HOST", "").strip()
    expected_name = os.environ.get("DATABASE_DEPLOY_NAME", "").strip()
    if arguments.target == "deploy":
        validate_deploy_target(uri, name, expected_host, expected_name)
        if not initialize_only and not name.endswith("_preview"):
            raise SeedError("Synthetic deploy seed requires a _preview database.")
    if arguments.dry_run:
        counts = {name: len(documents) for name, documents in dataset.items()}
    else:
        counts = seed_database(uri, name, dataset, target=arguments.target,
                               expected_host=expected_host, expected_database=expected_name,
                               initialize_only=initialize_only)
    for name, count in counts.items():
        print(f"{name}: {count}")
    print("Validated database plan." if arguments.dry_run else (
        "Initialized empty domain schema; no data seeded." if initialize_only else "Seeded synthetic graph."))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SeedError as error:
        print(f"Database seed failed: {error}", file=sys.stderr)
        raise SystemExit(1)
