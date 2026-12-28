"""What a bug report may hold: which numbers are there, never the numbers or the key."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant

from .const import CONF_SERVER
from .coordinator import SakerConfigEntry


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: SakerConfigEntry
) -> dict[str, Any]:
    """Describe the last answer by its shape."""
    data = entry.runtime_data.data or {}
    return {
        "server_is_saker_cloud": entry.data[CONF_SERVER] == "saker.fit",
        "last_update_success": entry.runtime_data.last_update_success,
        "present": {
            part: sorted(name for name, value in data[part].items() if value is not None)
            for part in ("nutrition", "body", "training")
            if part in data
        },
    }
