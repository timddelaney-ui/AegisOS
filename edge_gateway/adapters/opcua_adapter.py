"""OPC UA adapter: security policies, node read or subscription, quality-code filtering."""
from __future__ import annotations

import logging
from urllib.parse import urlsplit
from typing import Dict, List

from asyncua import Client

from .base import BaseDaqAdapter, Reading

log = logging.getLogger("aegis.edge.opcua")


def quality_good(status_code) -> bool:
    """OPC UA severity lives in the top two bits: 00 Good, 01 Uncertain, 10/11 Bad."""
    return (int(status_code.value) >> 30) == 0


class OpcUaAdapter(BaseDaqAdapter):
    protocol = "opcua"

    def _validate_connection(self) -> None:
        c = self.config.connection
        endpoint = c.get("endpoint", "")
        parsed = urlsplit(endpoint)
        if parsed.scheme != "opc.tcp" or not parsed.hostname:
            raise ValueError("OPC UA endpoint must be an opc.tcp URL with a hostname")
        policy = c.get("security_policy")
        if not policy:
            raise ValueError("OPC UA security_policy must be configured explicitly")
        if policy == "None":
            if parsed.hostname not in ("localhost", "127.0.0.1", "::1") or not c.get("allow_insecure_localhost"):
                raise ValueError("unsecured OPC UA is allowed only for explicitly enabled localhost testing")
        else:
            if policy not in ("Basic256Sha256", "Aes128Sha256RsaOaep", "Aes256Sha256RsaPss"):
                raise ValueError(f"unsupported OPC UA security policy: {policy!r}")
            if not all(c.get(key) for key in ("client_cert", "client_key", "server_cert")):
                raise ValueError("OPC UA secure connections require client_cert, client_key, and pinned server_cert")
            if c.get("security_mode", "SignAndEncrypt") not in ("Sign", "SignAndEncrypt"):
                raise ValueError("OPC UA security_mode must be 'Sign' or 'SignAndEncrypt'")
        if bool(c.get("username")) != bool(c.get("password")):
            raise ValueError("OPC UA username and password must be configured together")
        mode = c.get("mode", "poll")
        if mode not in ("poll", "subscribe"):
            raise ValueError("OPC UA mode must be 'poll' or 'subscribe'")
        if mode == "subscribe" and int(c.get("publish_ms", 250)) < 1:
            raise ValueError("OPC UA publish_ms must be positive")
        if any(not tag.source.get("node_id") for tag in self.config.tags):
            raise ValueError("each OPC UA tag requires a node_id")

    async def connect(self) -> None:
        c = self.config.connection
        self._validate_connection()
        self._client = Client(c["endpoint"], timeout=float(c.get("timeout_s", 4.0)))
        policy = c["security_policy"]
        if policy != "None":
            await self._client.set_security_string(
                f"{policy},{c.get('security_mode', 'SignAndEncrypt')},{c['client_cert']},{c['client_key']}"
                + (f",{c['server_cert']}" if c.get("server_cert") else ""))
        if c.get("username"):
            self._client.set_user(c["username"])
            self._client.set_password(c["password"])
        await self._client.connect()
        self._nodes = {ch: self._client.get_node(t.source["node_id"]) for ch, t in self.tags.items()}
        self._latest: Dict[str, Reading] = {}
        self._sub = None
        if c.get("mode") == "subscribe":
            self._sub = await self._client.create_subscription(int(c.get("publish_ms", 250)), self)
            self._by_nodeid = {n.nodeid: ch for ch, n in self._nodes.items()}
            await self._sub.subscribe_data_change(list(self._nodes.values()))

    # asyncua subscription handler
    def datachange_notification(self, node, val, data):
        ch = self._by_nodeid.get(node.nodeid)
        if ch is None:
            return
        good = quality_good(data.monitored_item.Value.StatusCode) and val is not None
        self._latest[ch] = self._reading(ch, val, good)

    def _reading(self, ch: str, val, good: bool) -> Reading:
        if not good:
            log.warning("OPC UA Bad quality on %s; excluded", ch)
            return Reading(ch, float("nan"), None, good=False)
        return self.apply_tag(self.tags[ch], float(val))

    async def poll_or_subscribe(self) -> List[Reading]:
        if self._sub is not None:
            out, self._latest = list(self._latest.values()), {}
            return out
        out = []
        for ch, node in self._nodes.items():
            dv = await node.read_data_value(raise_on_bad_status=False)
            val = dv.Value.Value if dv.Value is not None else None
            good = quality_good(dv.StatusCode) and val is not None
            out.append(self._reading(ch, val, good))
        return out

    async def disconnect(self) -> None:
        c = getattr(self, "_client", None)
        if c:
            try:
                await c.disconnect()
            except Exception:
                pass
            self._client = None

    async def browse(self, start="i=85", depth: int = 2) -> List[str]:
        """Return browse names under ``start`` (Objects folder) for tag-map authoring."""
        out: List[str] = []

        async def walk(node, d):
            for ch in await node.get_children():
                out.append(f"{ch.nodeid.to_string()}  {(await ch.read_browse_name()).Name}")
                if d > 1:
                    await walk(ch, d - 1)
        await walk(self._client.get_node(start), depth)
        return out
