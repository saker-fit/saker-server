"""Reads a person's daily summary from a Saker server."""

from __future__ import annotations

import asyncio
import re
from typing import Any

from aiohttp import ClientError, ClientSession, ClientTimeout
from yarl import URL

_TIMEOUT = ClientTimeout(total=20)
_KEY = re.compile(r"skr_[A-Za-z0-9_-]{43}")


class SakerError(Exception):
    """The server could not be reached or gave an answer that makes no sense."""


class SakerKeyError(SakerError):
    """The server does not accept the key."""


class SakerUnsupportedError(SakerError):
    """The address is not a Saker server with personal access keys."""


def looks_like_key(key: str) -> bool:
    """Whether this has the shape of a personal access key."""
    return _KEY.fullmatch(key) is not None


def server_origin(text: str) -> URL:
    """Turn what the person typed ("fit.example.com") into the server's origin."""
    text = text.strip()
    try:
        url = URL(text if "://" in text else f"https://{text}")
        valid = (
            # The key would be readable on the way over plain HTTP.
            url.scheme == "https"
            and bool(url.host)
            and url.user is None
            and url.path in ("", "/")
            and not url.query_string
            and not url.fragment
        )
    except ValueError:
        valid = False
    if not valid:
        raise SakerUnsupportedError("not an https address")
    return url.origin()


async def _get(
    session: ClientSession, url: URL, headers: dict[str, str] | None = None
) -> tuple[int, Any]:
    """Fetch JSON without following redirects, which could carry the key away."""
    try:
        async with session.get(
            url, headers=headers, timeout=_TIMEOUT, allow_redirects=False
        ) as response:
            if response.status != 200:
                return response.status, None
            return 200, await response.json(content_type=None)
    except (ClientError, asyncio.TimeoutError, ValueError) as error:
        raise SakerError("no usable answer") from error


async def discover(session: ClientSession, origin: URL) -> str:
    """Return the address of the server's API."""
    status, body = await _get(session, origin / ".well-known" / "saker")
    if status != 200:
        if status >= 500:
            raise SakerError(f"HTTP {status}")
        raise SakerUnsupportedError("no Saker server there")
    if (
        not isinstance(body, dict)
        or body.get("canonical_origin") != str(origin).rstrip("/")
        or "personal_keys_v1" not in (body.get("capabilities") or [])
    ):
        raise SakerUnsupportedError("no personal access keys there")
    try:
        api = URL(body["api_base_uri"])
    except (KeyError, TypeError, ValueError) as error:
        raise SakerUnsupportedError("no API address") from error
    # The key is only ever sent to the server itself or one of its subdomains,
    # never to another host a server names.
    host = (origin.host or "").lower()
    api_host = (api.host or "").lower()
    if (
        api.scheme != "https"
        or not api_host
        or not (api_host == host or api_host.endswith("." + host))
    ):
        raise SakerUnsupportedError("no API address")
    return str(api).rstrip("/")


async def fetch_summary(
    session: ClientSession, api: str, key: str
) -> dict[str, Any]:
    """Return today's summary for the key."""
    status, body = await _get(
        session,
        URL(api) / "personal" / "summary",
        {"Authorization": f"Bearer {key}"},
    )
    if status == 401:
        raise SakerKeyError("key refused")
    if status != 200:
        raise SakerError(f"HTTP {status}")
    if (
        not isinstance(body, dict)
        or body.get("version") != 1
        or not isinstance(body.get("account"), str)
        or not all(
            isinstance(body.get(part), dict)
            for part in ("nutrition", "body", "training")
        )
    ):
        raise SakerError("unexpected answer")
    return body
