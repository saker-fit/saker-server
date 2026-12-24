"""What every Saker entity shares."""

from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity import EntityDescription
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_SERVER, DOMAIN
from .coordinator import SakerCoordinator


class SakerEntity(CoordinatorEntity[SakerCoordinator]):
    """One number or fact about the account."""

    _attr_has_entity_name = True

    def __init__(
        self, coordinator: SakerCoordinator, description: EntityDescription
    ) -> None:
        """Tie the entity to its account."""
        super().__init__(coordinator)
        entry = coordinator.config_entry
        self.entity_description = description
        self._attr_unique_id = f"{entry.unique_id}_{description.key}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.unique_id)},
            name="Saker",
            manufacturer="Saker",
            entry_type=DeviceEntryType.SERVICE,
            configuration_url=f"https://{entry.data[CONF_SERVER]}",
        )
