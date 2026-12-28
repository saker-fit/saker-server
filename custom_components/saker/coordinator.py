"""Keeps the summary up to date."""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_API_KEY
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import SakerError, SakerKeyError, fetch_summary
from .const import CONF_API, DOMAIN, UPDATE_INTERVAL

_LOGGER = logging.getLogger(__name__)

type SakerConfigEntry = ConfigEntry[SakerCoordinator]


class SakerCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """One account's summary."""

    config_entry: SakerConfigEntry

    def __init__(self, hass: HomeAssistant, entry: SakerConfigEntry) -> None:
        """Set up the five-minute refresh."""
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=UPDATE_INTERVAL,
        )

    async def _async_update_data(self) -> dict[str, Any]:
        """Read the summary."""
        data = self.config_entry.data
        try:
            return await fetch_summary(
                async_get_clientsession(self.hass), data[CONF_API], data[CONF_API_KEY]
            )
        except SakerKeyError as error:
            raise ConfigEntryAuthFailed("The key no longer works") from error
        except SakerError as error:
            raise UpdateFailed(f"Saker did not answer: {error}") from error
