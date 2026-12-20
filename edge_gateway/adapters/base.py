"""BaseDaqAdapter: lifecycle, exponential-backoff reconnect, unit normalisation, outbox routing."""
from __future__ import annotations

import abc
import asyncio
import logging
import math
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Dict, Iterable, List, Optional, Set

from ..channels import ENCODER_CHANNELS
from ..store import EdgeStore
from .tag_map import AdapterConfig, Tag
from .units import normalize

log = logging.getLogger("aegis.edge.adapter")


@dataclass
class Reading:
    channel: str
    value: float
    unit: Optional[str] = None
    good: bool = True            # False = Bad quality: logged, never used for consensus/snapshots


class EdgeSink:
    """Turns normalised readings into snapshot + fluid totalizer events + encoder consensus rows."""

    def __init__(self, store: EdgeStore, encoder_max_age_s: float = 5.0):
        self.store = store
        self.encoder_max_age_s = encoder_max_age_s
        # Latest good depth per encoder, shared by every adapter feeding this sink.
        self._encoders: Dict[str, tuple] = {}

    def ingest(self, readings: Iterable[Reading], ts: Optional[str] = None, historical: int = 0,
               missing: Iterable[str] = ()) -> Dict[str, object]:
        ts = ts or datetime.now(timezone.utc).isoformat()
        channels: Dict[str, float] = {}
        bad: Set[str] = set()
        for r in readings:
            if r.good and math.isfinite(r.value):
                channels[r.channel] = r.value
            else:
                bad.add(r.channel)
                log.warning("bad-quality sample excluded: %s", r.channel)
        if channels:
            self.store.record_snapshots([{"ts": ts, "channels": channels}], is_historical_sync=historical)
            events = [{"ts": ts, "channel": c, "value": v, "event_type": "fluid_totalizer", "unit": "bbl"}
                      for c, v in channels.items() if c.endswith("_vol")]
            if events:
                self.store.record_events(events, is_historical_sync=historical)
        result = None
        missing = set(missing)
        if any(c in channels or c in bad or c in missing for c in ENCODER_CHANNELS):
            now = time.monotonic()
            cache = {} if historical else self._encoders
            for c in missing:
                cache.pop(c, None)
            for c in ENCODER_CHANNELS:
                if c in bad:
                    cache.pop(c, None)
                elif c in channels:
                    cache[c] = (channels[c], now)
            fresh = {c: v for c, (v, seen) in cache.items() if now - seen <= self.encoder_max_age_s}
            depths = {c: fresh.get(c) for c in ENCODER_CHANNELS}
            result = self.store.record_consensus(
                [{"ts": ts, "depths": depths, "excluded": sorted(bad & set(ENCODER_CHANNELS))}],
                is_historical_sync=historical)[0]
        return {"ts": ts, "channels": channels, "bad": sorted(bad), "consensus": result}

    def invalidate(self, channels: Iterable[str]) -> None:
        for channel in channels:
            self._encoders.pop(channel, None)


class BaseDaqAdapter(abc.ABC):
    protocol = "base"

    def __init__(self, config: AdapterConfig, sink: EdgeSink, *, poll_interval_s: float = 1.0,
                 backoff_initial_s: float = 0.5, backoff_max_s: float = 30.0):
        self.config, self.sink = config, sink
        self.tags: Dict[str, Tag] = {t.channel: t for t in config.tags}
        self.poll_interval_s = poll_interval_s
        self.backoff_initial_s, self.backoff_max_s = backoff_initial_s, backoff_max_s
        self.connected = False
        self.last_ok: Optional[float] = None
        self.last_error: Optional[str] = None
        self.reconnects = 0
        self.backoffs: List[float] = []

    # ---- lifecycle hooks -------------------------------------------------
    @abc.abstractmethod
    async def connect(self) -> None: ...

    @abc.abstractmethod
    async def poll_or_subscribe(self) -> List[Reading]:
        """Return raw readings for one cycle (poll adapters) or drain buffered subscription updates."""

    @abc.abstractmethod
    async def disconnect(self) -> None: ...

    async def health_check(self) -> Dict[str, object]:
        return {"adapter": self.config.name, "protocol": self.protocol, "connected": self.connected,
                "last_ok_age_s": None if self.last_ok is None else round(time.monotonic() - self.last_ok, 3),
                "last_error": self.last_error, "reconnects": self.reconnects}

    # ---- helpers ---------------------------------------------------------
    def apply_tag(self, tag: Tag, raw: float, good: bool = True) -> Reading:
        value = raw * tag.scale + tag.offset
        value, unit = normalize(value, tag.unit)
        return Reading(tag.channel, value, unit, good)

    def emit(self, readings: List[Reading], ts: Optional[str] = None) -> Dict[str, object]:
        # A polled source that omits a mapped channel no longer vouches for it. Subscriptions
        # only report changes, so their last value stays until it ages out.
        missing = () if self.config.connection.get("mode") == "subscribe" else (
            set(self.tags) - {r.channel for r in readings})
        out = self.sink.ingest(readings, ts=ts, missing=missing)
        if out["channels"]:
            self.last_ok = time.monotonic()
        return out

    async def run(self, stop: asyncio.Event) -> None:
        delay = self.backoff_initial_s
        while not stop.is_set():
            try:
                await self.connect()
                self.connected, delay = True, self.backoff_initial_s
                while not stop.is_set():
                    readings = await self.poll_or_subscribe()
                    if readings:
                        self.emit(readings)
                    elif self.config.connection.get("mode") != "subscribe":
                        self.sink.invalidate(self.tags)
                    try:
                        await asyncio.wait_for(stop.wait(), self.poll_interval_s)
                    except asyncio.TimeoutError:
                        pass
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.last_error = f"{type(exc).__name__}: {exc}"
                log.warning("%s failed (%s); reconnect in %.1fs", self.config.name, self.last_error, delay)
            finally:
                self.connected = False
                self.sink.invalidate(self.tags)
                try:
                    await self.disconnect()
                except Exception:
                    pass
            if stop.is_set():
                break
            self.reconnects += 1
            self.backoffs.append(delay)
            try:
                await asyncio.wait_for(stop.wait(), delay)
            except asyncio.TimeoutError:
                pass
            delay = min(delay * 2, self.backoff_max_s)
