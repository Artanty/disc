"""disc_type -> provider registry (py twin of providers/registry.ts)."""

_providers = {}


def register(disc_type, provider):
    _providers[disc_type] = provider


def unregister(disc_type):
    return _providers.pop(disc_type, None)


def provider_for(disc_type):
    provider = _providers.get(disc_type)
    if provider is None:
        from errors import HttpError
        raise HttpError(501, "unknown_disc_type",
                        "No provider is registered for disc type '%s'." % disc_type)
    return provider


def disc_types():
    return list(_providers.keys())


def register_defaults():
    from providers.google import GoogleDriveProvider
    register("google", GoogleDriveProvider())
    from providers.yandex import YandexDiskProvider
    register("yandex", YandexDiskProvider())
    from providers.mailru import MailruCloudProvider
    register("mailru", MailruCloudProvider())
