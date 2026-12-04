#!/usr/bin/env python3
"""Entry point kept for existing MCP client configs: python3 mcp_server.py

The implementation lives in the `mcp/` package (see mcp/__init__.py for the
module map).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mcp.server import main  # noqa: E402

if __name__ == "__main__":
    main()
