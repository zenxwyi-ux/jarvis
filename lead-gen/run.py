"""Obsidian Agent — entry point."""

from __future__ import annotations

import sys

if sys.platform == "win32":
    import codecs

    sys.stdout = codecs.getwriter("utf-8")(sys.stdout.buffer, "strict")
    sys.stderr = codecs.getwriter("utf-8")(sys.stderr.buffer, "strict")

import argparse
import asyncio
import logging
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

import uvicorn

_PORT = 5000
_HOST = "127.0.0.1"

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(name)s — %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("obsidian")


def _load_env_file() -> None:
    """Load environment variables from .env file if it exists."""
    env_path = Path(__file__).parent / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, _, value = line.partition("=")
                key = key.strip()
                value = value.strip()
                if key and value and key not in os.environ:
                    os.environ[key] = value
        logger.info("[Obsidian] Loaded .env file")


def _enforce_api_key() -> None:
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key:
        print(
            "\n[Obsidian] X GROQ_API_KEY is not set.\n"
            "  Windows:     set GROQ_API_KEY=your_key_here\n"
            "  Linux/macOS: export GROQ_API_KEY=your_key_here\n"
        )
        sys.exit(1)


def _check_port() -> None:
    """Exit early with a clear message if the port is already in use."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((_HOST, _PORT))
        except OSError:
            print(
                f"\n[Obsidian] ✗ Port {_PORT} is already in use.\n"
                f"  Kill the process using that port, or change _PORT in run.py.\n"
                f"  Windows: netstat -ano | findstr :{_PORT}\n"
            )
            sys.exit(1)


def _patch_event_loop() -> None:
    # Uvicorn needs SelectorEventLoop on Windows (ProactorEventLoop is default in 3.10+)
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())


def _start_server() -> None:
    try:
        from obsidian.dashboard import app

        uvicorn.run(
            app,
            host=_HOST,
            port=_PORT,
            log_level="info",  # info so startup errors are visible
            reload=False,
        )
    except Exception as exc:
        print(f"\n[Obsidian] ✗ Server crashed: {exc}\n")
        logger.exception("Server crashed")


def _wait_for_server(timeout: float = 10.0) -> bool:
    """Poll until the server responds or timeout expires."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((_HOST, _PORT), timeout=0.5):
                return True
        except OSError:
            time.sleep(0.2)
    return False


def _run_cli_mode(query: str, limit: int, headless: bool) -> None:
    """Run lead discovery in CLI mode (no web server)."""
    from obsidian.discovery import GMBScraper
    from obsidian.query_router import route_query

    os.environ["OBSIDIAN_HEADLESS"] = "1" if headless else "0"

    async def run_discovery():
        scraper = GMBScraper()
        try:
            await scraper.start()

            routed = route_query(query)
            print(
                f"[Obsidian] Using {routed.engine} engine for: {routed.processed_query}"
            )

            count = 0
            if routed.engine == "gmb":
                async for lead in scraper.harvest(routed.processed_query, "", limit):
                    count += 1
                    print(
                        f"[Obsidian] Found lead {count}: {lead.business_name} - {lead.website}"
                    )
            else:
                print(
                    f"[Obsidian] Dork mode not fully supported in CLI yet. Try a local query like 'plumbers in {query}'"
                )

            print(f"[Obsidian] Discovery complete. Found {count} leads.")
        except Exception as e:
            print(f"[Obsidian] Discovery failed: {e}")
            logger.exception("Discovery failed")
        finally:
            if scraper._context:
                await scraper._context.close()
            if scraper._worker_browser:
                await scraper._worker_browser.close()

    asyncio.run(run_discovery())


def main() -> None:
    parser = argparse.ArgumentParser(description="Obsidian Lead Discovery")
    parser.add_argument(
        "--query", "-q", type=str, help="Search query for lead discovery"
    )
    parser.add_argument(
        "--limit",
        "-l",
        type=int,
        default=10,
        help="Maximum leads to find (default: 10)",
    )
    parser.add_argument(
        "--headless",
        type=str,
        default="1",
        choices=["0", "1"],
        help="Run in headless mode (default: 1)",
    )
    args = parser.parse_args()

    _load_env_file()

    if args.query:
        headless = args.headless == "1"
        print(
            f"[Obsidian] CLI Mode: Finding {args.limit} leads for '{args.query}' (headless={headless})"
        )
        _run_cli_mode(args.query, args.limit, headless)
        return

    _enforce_api_key()
    _check_port()
    _patch_event_loop()

    print(f"[Obsidian] Starting server on http://{_HOST}:{_PORT} …")

    server_thread = threading.Thread(target=_start_server, daemon=True)
    server_thread.start()

    if _wait_for_server(timeout=300.0):
        url = f"http://{_HOST}:{_PORT}"
        print(f"[Obsidian] ✓ Server ready → {url}")
        webbrowser.open(url)
    else:
        print(
            "[Obsidian] ✗ Server did not start within 15 seconds.\n"
            "  Check the logs above for import errors or missing packages.\n"
            "  Quick debug: set OBSIDIAN_HEADLESS=0 and re-run to see the browser."
        )
        sys.exit(1)

    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        print("\n[Obsidian] Shutting down.")


if __name__ == "__main__":
    main()
