"""Generate a new Compose file with one read-only application tree per active role.

Run on the deployment host with a complete, versioned application directory.
The output is sensitive like the input. Do not commit either Compose file.
"""
import argparse
import json
from pathlib import Path


def align(config, source):
    source = Path(source).resolve(strict=True)
    services = config["services"]
    roles = [key for key, service in services.items()
             if key == "api" or (key.startswith("worker") and not service.get("profiles"))]
    for module in ("routers/jobs.py", "worker.py", "services/model_editions.py"):
        if not (source / module).is_file():
            raise ValueError(f"Incomplete release, missing {module}")
    for role in roles:
        keep = []
        for mount in services[role].get("volumes", []):
            if isinstance(mount, str):
                fields = mount.split(":")
                target = fields[1] if len(fields) > 1 else fields[0]
                readonly = len(fields) > 2 and "ro" in fields[2].split(",")
            else:
                target = mount["target"]
                readonly = mount.get("read_only")
            if target == "/app/app" or target.startswith("/app/app/"):
                if not readonly or (target != "/app/app" and not target.endswith(".py")):
                    raise ValueError(f"Unexpected mount on {role}: {target}")
            else:
                keep.append(mount)
        services[role]["volumes"] = keep + [dict(type="bind", source=str(source),
                                                target="/app/app", read_only=True)]
    return roles


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("current", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--web-image")
    args = parser.parse_args()
    config = json.loads(args.current.read_text())
    roles = align(config, args.source)
    if args.web_image:
        config["services"]["web"]["image"] = args.web_image
    with args.output.open("x") as f:
        args.output.chmod(0o600)
        json.dump(config, f, indent=2, ensure_ascii=False)
    print(" ".join(roles))
