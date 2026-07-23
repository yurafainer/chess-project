"""Legacy compatibility module.

API clients now live in ai_providers.py and read credentials from environment
variables. No credentials should be committed to this repository.
"""

client = None
