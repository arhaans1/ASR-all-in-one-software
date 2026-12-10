#!/usr/bin/env python3
"""A TCP proxy that adds latency in each direction, to see how pages behave when the database is far away.

    python3 scripts/perf/latency-proxy.py LISTEN_PORT TARGET_HOST:TARGET_PORT CONTROL_FILE

The one-way delay in milliseconds is read from CONTROL_FILE (re-read every 0.5 s; missing = 0), so it can change
while the app runs: ~105 ms one way is US East to Singapore, ~1 ms is the same region. Ordering is kept per direction.
"""
import asyncio, sys, time

listen_port = int(sys.argv[1])
target_host, target_port = sys.argv[2].rsplit(":", 1)
control = sys.argv[3]
delay = 0.0


async def watch_control():
    global delay
    while True:
        try:
            delay = float(open(control).read().strip() or 0) / 1000
        except (OSError, ValueError):
            delay = 0.0
        await asyncio.sleep(0.5)


async def pipe(reader, writer):
    queue: asyncio.Queue = asyncio.Queue()

    async def read():
        while True:
            data = await reader.read(65536)
            await queue.put((time.monotonic() + delay, data))
            if not data:
                return

    async def write():
        while True:
            due, data = await queue.get()
            wait = due - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            if not data:
                writer.close()
                return
            writer.write(data)
            await writer.drain()

    await asyncio.gather(read(), write(), return_exceptions=True)


async def handle(client_reader, client_writer):
    try:
        server_reader, server_writer = await asyncio.open_connection(target_host, int(target_port))
    except OSError:
        client_writer.close()
        return
    await asyncio.gather(pipe(client_reader, server_writer), pipe(server_reader, client_writer), return_exceptions=True)


async def main():
    asyncio.create_task(watch_control())
    server = await asyncio.start_server(handle, "127.0.0.1", listen_port)
    async with server:
        await server.serve_forever()


asyncio.run(main())
