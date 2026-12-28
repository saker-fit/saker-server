"""Asks for the server and the key."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_API_KEY
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from .api import (
    SakerError,
    SakerKeyError,
    SakerUnsupportedError,
    discover,
    fetch_summary,
    looks_like_key,
    server_origin,
)
from .const import CONF_API, CONF_SERVER, DEFAULT_SERVER, DOMAIN

_KEY_FIELD = TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD))


class SakerConfigFlow(ConfigFlow, domain=DOMAIN):
    """Connects one Saker account."""

    VERSION = 1

    async def _check(
        self, server: str, key: str
    ) -> tuple[dict[str, Any], str, dict[str, str]]:
        """Try the server and key: the entry's data, the account, or the errors."""
        session = async_get_clientsession(self.hass)
        key = key.strip()
        if not looks_like_key(key):
            return {}, "", {CONF_API_KEY: "invalid_auth"}
        try:
            origin = server_origin(server)
            api = await discover(session, origin)
            summary = await fetch_summary(session, api, key)
        except SakerKeyError:
            return {}, "", {CONF_API_KEY: "invalid_auth"}
        except SakerUnsupportedError:
            return {}, "", {CONF_SERVER: "unsupported"}
        except SakerError:
            return {}, "", {"base": "cannot_connect"}
        name = str(origin).removeprefix("https://").rstrip("/")
        data = {CONF_SERVER: name, CONF_API: api, CONF_API_KEY: key}
        return data, f"{name}_{summary['account']}", {}

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Connect an account."""
        errors: dict[str, str] = {}
        if user_input is not None:
            data, account, errors = await self._check(
                user_input[CONF_SERVER], user_input[CONF_API_KEY]
            )
            if not errors:
                await self.async_set_unique_id(account)
                self._abort_if_unique_id_configured(updates=data)
                return self.async_create_entry(
                    title=f"Saker ({data[CONF_SERVER]})", data=data
                )
        return self.async_show_form(
            step_id="user",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema(
                    {
                        vol.Required(CONF_SERVER, default=DEFAULT_SERVER): str,
                        vol.Required(CONF_API_KEY): _KEY_FIELD,
                    }
                ),
                {CONF_SERVER: (user_input or {}).get(CONF_SERVER, DEFAULT_SERVER)},
            ),
            errors=errors,
        )

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> ConfigFlowResult:
        """The key was ended: ask for another."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Take a new key for the same account."""
        errors: dict[str, str] = {}
        entry = self._get_reauth_entry()
        if user_input is not None:
            data, account, errors = await self._check(
                entry.data[CONF_SERVER], user_input[CONF_API_KEY]
            )
            if CONF_SERVER in errors:
                errors = {"base": errors[CONF_SERVER]}
            if not errors:
                await self.async_set_unique_id(account)
                self._abort_if_unique_id_mismatch(reason="wrong_account")
                return self.async_update_reload_and_abort(entry, data_updates=data)
        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=vol.Schema({vol.Required(CONF_API_KEY): _KEY_FIELD}),
            description_placeholders={"server": entry.data[CONF_SERVER]},
            errors=errors,
        )
