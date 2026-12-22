"""Saker: today's food, weight and training from a Saker account."""

from __future__ import annotations

from homeassistant.const import Platform
from homeassistant.core import HomeAssistant

from .coordinator import SakerConfigEntry, SakerCoordinator

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]


async def async_setup_entry(hass: HomeAssistant, entry: SakerConfigEntry) -> bool:
    """Set up one account."""
    coordinator = SakerCoordinator(hass, entry)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: SakerConfigEntry) -> bool:
    """Remove one account."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
