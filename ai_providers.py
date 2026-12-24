import logging
import os
import re
from decimal import Decimal, InvalidOperation
from dataclasses import dataclass

import httpx
from google import genai
from google.genai import types, errors


class ProviderError(RuntimeError):
    pass


logger = logging.getLogger(__name__)
OPENAI_DEFAULT_MODEL = "gpt-6.2-sol"
ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-5-6"
OPENAI_FAST_MODEL = "gpt-6-luna"
ANTHROPIC_FAST_MODEL = "claude-haiku-5-5"
OPENAI_STRONG_MODEL = "gpt-6.2-sol"
ANTHROPIC_STRONG_MODEL = "claude-sonnet-5-6"


def _configured_model(name: str, default: str) -> str:
    return os.getenv(name, "").strip() or default


def _has_key(name: str) -> bool:
    return bool(os.getenv(name, "").strip())


@dataclass(frozen=True)
class ProviderInfo:
    key: str
    label: str
    model: str
    configured: bool


SYSTEM_PROMPT = (
    "You are a chess engine. Return exactly one legal chess move and nothing else. "
    "Use UCI notation (for example e2e4, g1f3, e7e8q) or SAN notation "
    "(for example e4, Nf3, O-O)."
)


def _required_env(name: str, provider: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise ProviderError(
            f"{provider} is not configured. Add {name} to the server .env file."
        )
    return value


def provider_catalog() -> list[ProviderInfo]:
    return [
        ProviderInfo(
            "gemini",
            "Gemini",
            os.getenv("GEMINI_MODEL", "gemini-3.6-flash"),
            _has_key("GEMINI_API_KEY"),
        ),
        ProviderInfo(
            "chatgpt",
            "ChatGPT",
            _configured_model("OPENAI_MODEL", OPENAI_DEFAULT_MODEL),
            _has_key("OPENAI_API_KEY"),
        ),
        ProviderInfo(
            "claude",
            "Claude",
            _configured_model("ANTHROPIC_MODEL", ANTHROPIC_DEFAULT_MODEL),
            _has_key("ANTHROPIC_API_KEY"),
        ),
        ProviderInfo(
            "grok",
            "Grok",
            os.getenv("XAI_MODEL", "grok-4.5"),
            _has_key("XAI_API_KEY"),
        ),
        ProviderInfo(
            "openrouter",
            "OpenRouter",
            os.getenv("OPENROUTER_MODEL", "openrouter/free"),
            _has_key("OPENROUTER_API_KEY"),
        ),
        ProviderInfo(
            "deepseek",
            "DeepSeek (OpenRouter Free)",
            "automatic free DeepSeek model",
            _has_key("OPENROUTER_API_KEY"),
        ),
        ProviderInfo(
            "qwen",
            "Qwen (OpenRouter Free)",
            "automatic free Qwen model",
            _has_key("OPENROUTER_API_KEY"),
        ),
    ]


def _gemini(prompt: str) -> str:
    api_key = _required_env("GEMINI_API_KEY", "Gemini")
    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=12_000),
    )
    try:
        response = client.models.generate_content(
            model=os.getenv("GEMINI_MODEL", "gemini-3.6-flash"),
            contents=prompt,
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                temperature=0.1,
                max_output_tokens=300,
            ),
        )
        return response.text or ""
    finally:
        client.close()


def _openai(prompt: str) -> str:
    api_key = _required_env("OPENAI_API_KEY", "OpenAI")
    model = _configured_model("OPENAI_MODEL", OPENAI_DEFAULT_MODEL)
    payload = {
        "model": model,
        "instructions": SYSTEM_PROMPT,
        "input": prompt,
        "max_output_tokens": 512,
    }
    # Luna defaults to medium reasoning. This endpoint needs a single short
    # move, not a hidden reasoning trace that exhausts the output budget.
    # Keep legacy and other explicitly selected models' request shape intact.
    timeout = 12
    if model == OPENAI_FAST_MODEL or model.startswith(OPENAI_FAST_MODEL + "-"):
        payload["reasoning"] = {"effort": "none"}
    elif model == OPENAI_STRONG_MODEL or model.startswith(OPENAI_STRONG_MODEL + "-"):
        # Sol rejects reasoning=none. Give its low-effort reasoning a bounded
        # budget that still leaves room for the final UCI move.
        payload["reasoning"] = {"effort": "low"}
        payload["max_output_tokens"] = 1536
        timeout = 16
    response = httpx.post(
        "https://api.openai.com/v1/responses",
        headers={"Authorization": f"Bearer {api_key}"},
        json=payload,
        timeout=timeout,
    )
    response.raise_for_status()
    data = response.json()
    if data.get("status") == "incomplete":
        raise ProviderError("OpenAI response was incomplete; no move accepted. Check model settings.")
    direct_text = data.get("output_text")
    if isinstance(direct_text, str) and direct_text.strip():
        return direct_text
    # Collect every output text block, rather than silently accepting a move
    # when a later block adds a second candidate.
    text_blocks = [
        content["text"]
        for item in data.get("output", [])
        for content in item.get("content", [])
        if content.get("type") == "output_text"
        and isinstance(content.get("text"), str) and content["text"].strip()
    ]
    if text_blocks:
        return "\n".join(text_blocks)
    raise ProviderError("OpenAI returned no text move.")


def _claude(prompt: str) -> str:
    api_key = _required_env("ANTHROPIC_API_KEY", "Claude")
    model = _configured_model("ANTHROPIC_MODEL", ANTHROPIC_DEFAULT_MODEL)
    payload = {
        "model": model,
        "system": SYSTEM_PROMPT,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 128,
    }
    timeout = 12
    version = "2023-06-01"
    if model == ANTHROPIC_FAST_MODEL or model.startswith(ANTHROPIC_FAST_MODEL + "-"):
        # Haiku 5.5 rejects temperature/top_p/top_k. Turn off adaptive
        # thinking explicitly for this one-move, low-latency workload.
        payload["thinking"] = {"type": "disabled"}
    elif model == ANTHROPIC_STRONG_MODEL or model.startswith(ANTHROPIC_STRONG_MODEL + "-"):
        # Sonnet 5.6 accepts adaptive thinking only. No sampling parameters.
        payload["thinking"] = {"type": "adaptive"}
        payload["output_config"] = {"effort": "low"}
        payload["max_tokens"] = 1536
        version = "2026-10-21"
        timeout = 16
    elif re.match(r"^claude-(?:haiku|sonnet|opus)-4-[0-6](?:-|$)", model) or model.startswith("claude-3"):
        # The legacy Claude models support temperature.
        payload["temperature"] = 0.1
    response = httpx.post(
        "https://api.anthropic.com/v1/messages",
        headers={
            "x-api-key": api_key,
            "anthropic-version": version,
            "content-type": "application/json",
        },
        json=payload,
        timeout=timeout,
    )
    response.raise_for_status()
    data = response.json()
    if data.get("stop_reason") == "max_tokens":
        raise ProviderError("Claude response was truncated; check the model output limit.")
    text_blocks = [
        block["text"] for block in data.get("content", [])
        if block.get("type") == "text"
        and isinstance(block.get("text"), str) and block["text"].strip()
    ]
    if text_blocks:
        return "\n".join(text_blocks)
    raise ProviderError("Claude returned no text move.")


def _grok(prompt: str) -> str:
    api_key = _required_env("XAI_API_KEY", "Grok")
    response = httpx.post(
        "https://api.x.ai/v1/chat/completions",
        headers={"Authorization": f"Bearer {api_key}"},
        json={
            "model": os.getenv("XAI_MODEL", "grok-4.5"),
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.1,
            "max_tokens": 30,
        },
        timeout=12,
    )
    response.raise_for_status()
    return response.json()["choices"][0]["message"]["content"]


def _is_zero_price(value) -> bool:
    try:
        number = Decimal(str(value))
        return number.is_finite() and number == 0
    except (InvalidOperation, ValueError, TypeError):
        return False


def _find_free_openrouter_model(api_key: str, family: str) -> str:
    response = httpx.get(
        "https://openrouter.ai/api/v1/models",
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=5,
    )
    response.raise_for_status()
    prefix = f"{family.lower()}/"
    candidates = []

    for model in response.json().get("data", []):
        model_id = str(model.get("id", "")).lower()
        pricing = model.get("pricing") or {}
        if (
            model_id.startswith(prefix)
            and _is_zero_price(pricing.get("prompt"))
            and _is_zero_price(pricing.get("completion"))
            and _is_zero_price(pricing.get("request", 0))
        ):
            candidates.append(model["id"])

    if not candidates:
        raise ProviderError(
            f"No free {family.title()} model is currently available on OpenRouter."
        )

    candidates.sort(key=lambda model_id: (":free" not in model_id, model_id))
    return candidates[0]


def _openrouter_request(prompt: str, model: str) -> str:
    api_key = _required_env("OPENROUTER_API_KEY", "OpenRouter")
    response = httpx.post(
        "https://openrouter.ai/api/v1/chat/completions",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": os.getenv("APP_URL", "http://localhost:5173"),
            "X-OpenRouter-Title": "AI Chess Arena",
        },
        json={
            "model": model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.1,
            "max_tokens": 200,
        },
        timeout=12,
    )
    response.raise_for_status()
    return response.json()["choices"][0]["message"]["content"]


def _openrouter(prompt: str) -> str:
    return _openrouter_request(
        prompt, os.getenv("OPENROUTER_MODEL", "openrouter/free")
    )


def _deepseek_openrouter(prompt: str) -> str:
    api_key = _required_env("OPENROUTER_API_KEY", "OpenRouter")
    return _openrouter_request(
        prompt, _find_free_openrouter_model(api_key, "deepseek")
    )


def _qwen_openrouter(prompt: str) -> str:
    api_key = _required_env("OPENROUTER_API_KEY", "OpenRouter")
    return _openrouter_request(prompt, _find_free_openrouter_model(api_key, "qwen"))


PROVIDERS = {
    "gemini": _gemini,
    "chatgpt": _openai,
    "openai": _openai,
    "claude": _claude,
    "grok": _grok,
    "openrouter": _openrouter,
    "deepseek": _deepseek_openrouter,
    "qwen": _qwen_openrouter,
}


def _http_failure_detail(provider: str, response: httpx.Response) -> str:
    """Return an actionable public-safe error, without exposing upstream text."""
    status = response.status_code
    try:
        error = response.json().get("error", {})
        if not isinstance(error, dict):
            error = {}
    except (ValueError, AttributeError):
        error = {}
    code = str(error.get("code") or error.get("type") or "").lower()
    message = str(error.get("message") or "").lower()

    if status == 402 or code in {
        "insufficient_quota", "billing_hard_limit_reached", "organization_usage_limit_exceeded",
        "billing_error", "credit_balance_too_low",
    } or (status in {400, 429} and any(
        phrase in message for phrase in ("credit balance is too low", "insufficient credit", "billing hard limit")
    )):
        detail = "API billing or credits exhausted; check the provider's billing page"
    elif status == 404 or code == "model_not_found":
        detail = "model or resource not available; check model ID and project access"
    elif status == 401:
        detail = "API key rejected; check the server configuration"
    elif status == 403:
        detail = "access denied; check API key permissions and model access"
    elif status == 429:
        detail = "rate limit or quota exceeded; check provider limits before retrying"
    elif status == 400:
        detail = "model or request configuration rejected; check model parameters and account status"
    elif status >= 500:
        detail = "provider service unavailable; retry later"
    else:
        detail = "provider request failed"

    # Upstream messages, bodies, headers and exception strings can contain
    # credentials or private inputs. Log only this fixed classification and
    # a narrowly validated request ID; never relay upstream text to clients.
    request_id = response.headers.get("x-request-id") or response.headers.get("request-id") or ""
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,96}", request_id):
        request_id = "-"
    # An upstream request ID should not be a credential, even if it happens
    # to contain a syntactically permitted string.
    if request_id.lower().startswith(("sk-", "sk_", "key-", "bearer")):
        request_id = "-"
    logger.warning("provider=%s status=%s detail=%s request_id=%s", provider, status, detail, request_id)
    return f"{provider} HTTP {status}: {detail}"


def request_move(provider: str, prompt: str) -> str:
    adapter = PROVIDERS.get(provider.lower())
    if not adapter:
        raise ProviderError(
            f"Unknown AI provider '{provider}'. Choose gemini, chatgpt, claude, "
            "grok, openrouter, deepseek, or qwen."
        )
    try:
        response_text = adapter(prompt)
        if not isinstance(response_text, str) or not response_text.strip():
            raise ProviderError(f"{provider} returned an empty response.")
        return response_text.strip().replace("`", "")
    except httpx.HTTPStatusError as error:
        raise ProviderError(_http_failure_detail(provider.lower(), error.response)) from error
    except errors.APIError as error:
        raise ProviderError(f"{provider} API returned an error (code {error.code}).") from error
    except httpx.HTTPError as error:
        raise ProviderError(f"{provider} connection failed.") from error
    except (KeyError, IndexError, TypeError, ValueError, AttributeError) as error:
        raise ProviderError(f"{provider} returned an unexpected response format.") from error
