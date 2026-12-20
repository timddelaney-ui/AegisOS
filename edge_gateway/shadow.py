"""Shadow-test service: tag-map adapters -> SQLite store -> MQTT batch replay (cloud topics).

Read-only towards the rig: Modbus FC3/FC4, OPC UA reads/subscriptions, WITS0 receive.
"""

import asyncio
import logging
import math
import os
import signal
import threading

from .adapters import EdgeSink, build_adapter, load_tag_map
from .adapters.units import normalize
from .replay import MqttReplayRunner
from .store import EdgeStore

logger = logging.getLogger("aegis.edge.shadow")


def check_unique_channels(configs) -> None:
    owner = {}
    for cfg in configs:
        for tag in cfg.tags:
            if tag.channel in owner:
                raise ValueError(f"channel {tag.channel!r} mapped by both {owner[tag.channel]!r} and {cfg.name!r}")
            owner[tag.channel] = cfg.name


def validate_shadow_map(configs) -> None:
    if not configs:
        raise ValueError("tag map has no adapters")
    check_unique_channels(configs)
    for cfg in configs:
        if not cfg.tags:
            raise ValueError(f"{cfg.name}: no mapped channels")
        for tag in cfg.tags:
            if not math.isfinite(tag.scale) or not tag.scale or not math.isfinite(tag.offset):
                raise ValueError(f"{tag.channel}: require finite offset and finite nonzero scale")
            if tag.channel == "injector_direction":
                if tag.unit:
                    raise ValueError("injector_direction is a unitless code")
                continue
            expected = next(unit for suffix, unit in (
                ("_ft_per_min", "ft/min"), ("_ft", "ft"), ("_psi", "psi"),
                ("_lbs", "lbs"), ("_vol", "bbl"), ("_rate", "bbl/min"),
            ) if tag.channel.endswith(suffix))
            _, unit = normalize(1.0, tag.unit)
            if unit != expected or tag.unit.strip().lower() == "kg":
                raise ValueError(f"{tag.channel}: require explicit units convertible to {expected}; verify the instrument basis")


async def serve(adapters, runner, stop: asyncio.Event) -> None:
    thread = threading.Thread(target=runner.run, name="mqtt-replay", daemon=True)
    thread.start()
    tasks = [asyncio.create_task(a.run(stop)) for a in adapters]
    try:
        while not stop.is_set():
            if not thread.is_alive():
                raise RuntimeError("MQTT replay thread exited")
            if any(t.done() for t in tasks):
                raise RuntimeError("DAQ adapter task exited")
            await asyncio.sleep(0.25)
    finally:
        stop.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        runner.stop()
        thread.join(timeout=10)


def main() -> None:
    logging.basicConfig(level=os.getenv("AEGIS_LOG_LEVEL", "INFO").upper(),
                        format="%(asctime)s %(levelname)s %(name)s %(message)s")
    configs = load_tag_map(os.environ["AEGIS_TAG_MAP"])
    validate_shadow_map(configs)
    store = EdgeStore(os.getenv("AEGIS_SQLITE_PATH", "/var/lib/aegis-edge/shadow.sqlite3"),
                      os.environ["AEGIS_ORG_ID"], os.environ["AEGIS_RIG_ID"])
    sink = EdgeSink(store)
    adapters = [build_adapter(c, sink) for c in configs]
    runner = MqttReplayRunner(
        store, host=os.environ["AEGIS_MQTT_HOST"], port=int(os.getenv("AEGIS_MQTT_PORT", "8883")),
        ca_file=os.environ["AEGIS_MQTT_CA_FILE"],
        client_cert=os.getenv("AEGIS_MQTT_CLIENT_CERT"), client_key=os.getenv("AEGIS_MQTT_CLIENT_KEY"),
        username=os.getenv("AEGIS_MQTT_USERNAME"), password=os.getenv("AEGIS_MQTT_PASSWORD"))

    async def run():
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, stop.set)
        await serve(adapters, runner, stop)

    try:
        asyncio.run(run())
    finally:
        store.close()


if __name__ == "__main__":
    main()
