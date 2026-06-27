#!/bin/bash

echo "============================================"
echo "          JARVIS-OS v1.0"
echo "    Multimodal Local Orchestrator"
echo "============================================"
echo ""

# Check if bun is installed
if ! command -v bun &> /dev/null; then
    echo "ERROR: Bun is not installed"
    echo "Please install from https://bun.sh"
    exit 1
fi

# Start dashboard server in background
echo "Starting Dashboard Server..."
bun run src/server/server.ts &
SERVER_PID=$!

# Wait for server
sleep 2

# Start JARVIS core
echo "Starting JARVIS Core..."
bun run index.ts

# Cleanup on exit
kill $SERVER_PID 2>/dev/null