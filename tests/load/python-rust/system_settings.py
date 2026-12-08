"""Keep the throttle middleware active with enough budget for a full local route sweep."""

from trial_settings import *  # noqa: F401,F403

from trial_settings import REST_FRAMEWORK as base_framework

REST_FRAMEWORK = {
    **base_framework,
    "DEFAULT_THROTTLE_RATES": {**base_framework["DEFAULT_THROTTLE_RATES"], "user": "1000000/hour"},
}
