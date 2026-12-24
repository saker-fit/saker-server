"""Saker's yes-or-no facts, handy for automations."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .coordinator import SakerConfigEntry
from .entity import SakerEntity

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class SakerBinaryDescription(BinarySensorEntityDescription):
    """A fact and where it is in the summary."""

    value: Callable[[dict[str, Any]], bool]


BINARY_SENSORS: tuple[SakerBinaryDescription, ...] = (
    SakerBinaryDescription(
        key="trained_today",
        translation_key="trained_today",
        value=lambda data: data["training"].get("trained_today") is True,
    ),
    SakerBinaryDescription(
        key="fasting",
        translation_key="fasting",
        value=lambda data: data["nutrition"].get("fasting_since") is not None,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SakerConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Add the facts."""
    async_add_entities(
        SakerBinarySensor(entry.runtime_data, description)
        for description in BINARY_SENSORS
    )


class SakerBinarySensor(SakerEntity, BinarySensorEntity):
    """One fact of the summary."""

    entity_description: SakerBinaryDescription

    @property
    def is_on(self) -> bool:
        """The fact now."""
        return self.entity_description.value(self.coordinator.data)
