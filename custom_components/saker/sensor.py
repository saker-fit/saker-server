"""Saker's numbers."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import UnitOfMass, UnitOfTime, UnitOfVolume
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .coordinator import SakerConfigEntry
from .entity import SakerEntity

PARALLEL_UPDATES = 0


@dataclass(frozen=True, kw_only=True)
class SakerSensorDescription(SensorEntityDescription):
    """A sensor and where its value is in the summary."""

    value: Callable[[dict[str, Any]], str | int | float | date | datetime | None]
    attributes: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None


def _number(
    key: str,
    part: str,
    unit: str | None,
    *,
    source: str | None = None,
    resets_daily: bool = False,
    **more: Any,
) -> SakerSensorDescription:
    """Describe a number of the summary."""
    name = source or key
    return SakerSensorDescription(
        key=key,
        translation_key=key,
        native_unit_of_measurement=unit,
        state_class=SensorStateClass.TOTAL_INCREASING
        if resets_daily
        else SensorStateClass.MEASUREMENT,
        value=lambda data: data[part].get(name),
        **more,
    )


def _time(value: Any) -> datetime | None:
    return dt_util.parse_datetime(value) if isinstance(value, str) else None


def _session(data: dict[str, Any], which: str) -> dict[str, Any]:
    return data["training"].get(which) or {}


def _session_sensor(key: str, which: str) -> SakerSensorDescription:
    """Describe the last or the next workout: its name, with the rest beside it."""
    return SakerSensorDescription(
        key=key,
        translation_key=key,
        # Home Assistant takes at most 255 characters.
        value=lambda data: (_session(data, which).get("name") or "")[:255] or None,
        attributes=lambda data: {
            name: value
            for name, value in _session(data, which).items()
            if name != "name"
        },
    )


SENSORS: tuple[SakerSensorDescription, ...] = (
    # Food can be deleted again during the day, so calories and macros are plain
    # measurements rather than totals that only grow.
    _number("calories", "nutrition", "kcal"),
    _number("calorie_target", "nutrition", "kcal"),
    _number("calories_left", "nutrition", "kcal"),
    _number(
        "protein",
        "nutrition",
        UnitOfMass.GRAMS,
        source="protein_g",
        suggested_display_precision=0,
    ),
    _number("protein_target", "nutrition", UnitOfMass.GRAMS, source="protein_target_g"),
    _number(
        "carbs",
        "nutrition",
        UnitOfMass.GRAMS,
        source="carbs_g",
        suggested_display_precision=0,
    ),
    _number(
        "fat",
        "nutrition",
        UnitOfMass.GRAMS,
        source="fat_g",
        suggested_display_precision=0,
    ),
    _number(
        "water",
        "nutrition",
        UnitOfVolume.MILLILITERS,
        source="water_ml",
        device_class=SensorDeviceClass.VOLUME_STORAGE,
    ),
    _number(
        "weight",
        "body",
        UnitOfMass.KILOGRAMS,
        source="weight_kg",
        device_class=SensorDeviceClass.WEIGHT,
        suggested_display_precision=1,
    ),
    SakerSensorDescription(
        key="weighed_at",
        translation_key="weighed_at",
        device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda data: _time(data["body"].get("weighed_at")),
    ),
    _number("steps", "body", "steps", resets_daily=True),
    _number("sessions_this_week", "training", "sessions"),
    _number(
        "training_time_this_week",
        "training",
        UnitOfTime.MINUTES,
        source="minutes_this_week",
        device_class=SensorDeviceClass.DURATION,
    ),
    _number("week_streak", "training", UnitOfTime.WEEKS),
    _session_sensor("last_workout", "last"),
    _session_sensor("next_workout", "next"),
    SakerSensorDescription(
        key="fasting_since",
        translation_key="fasting_since",
        device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda data: _time(data["nutrition"].get("fasting_since")),
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SakerConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Add the sensors."""
    async_add_entities(
        SakerSensor(entry.runtime_data, description) for description in SENSORS
    )


class SakerSensor(SakerEntity, SensorEntity):
    """One number of the summary."""

    entity_description: SakerSensorDescription

    @property
    def native_value(self) -> str | int | float | date | datetime | None:
        """The number now."""
        return self.entity_description.value(self.coordinator.data)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        """What belongs beside it, such as a workout's date."""
        attributes = self.entity_description.attributes
        return attributes(self.coordinator.data) if attributes else None
