from datetime import date, datetime, timedelta, timezone
from functools import lru_cache


BRAZIL_TIME = timezone(timedelta(hours=-3))


@lru_cache(maxsize=16384)
def listing_time(value: str | None) -> str | None:
    """Return the platform's listing date or date and time in Brasília time."""
    if not value:
        return None
    try:
        if len(value) == 10:
            return date.fromisoformat(value).isoformat()
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if stamp.tzinfo is not None:
            stamp = stamp.astimezone(BRAZIL_TIME)
        elif not (stamp.hour or stamp.minute or stamp.second or stamp.microsecond):
            # Older imports also stored date-only values as naive midnight.
            return stamp.date().isoformat()
        return stamp.replace(tzinfo=None).isoformat(timespec="seconds")
    except (ValueError, OverflowError):
        return None
