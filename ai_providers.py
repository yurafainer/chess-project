import os
from dataclasses import dataclass

import httpx
from google import genai
from google.genai import types, errors


class ProviderError(RuntimeError):
    pass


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
            bool(os.getenv("GEMINI_API_KEY")),
        ),
        ProviderInfo(
            "chatgpt",
            "ChatGPT",
            os.getenv("OPENAI_MODEL", "gpt-5-mini"),
            bool(os.getenv("OPENAI_API_KEY")),
        ),
        ProviderInfo(
            "claude",
            "Claude",
            os.getenv("ANTHROPIC_MODEL", "claude-haiku-4-5-20251001"),
            bool(os.getenv("ANTHROPIC_API_KEY")),
        ),
        ProviderInfo(
            "grok",
            "Grok",
            os.getenv("XAI_MODEL", "grok-4.5"),
            bool(os.getenv("XAI_API_KEY")),
        ),
        ProviderInfo(
            "openrouter",
            "OpenRouter",
            os.getenv("OPENROUTER_MODEL", "openrouter/free"),
            bool(os.getenv("OPENROUTER_API_KEY")),
        ),
        ProviderInfo(
            "deepseek",
            "DeepSeek (OpenRouter Free)",
            "automatic free DeepSeek model",
            bool(os.getenv("OPENROUTER_API_KEY")),
        ),
        ProviderInfo(
            "qwen",
            "Qwen (OpenRouter Free)",
            "automatic free Qwen model",
            bool(os.getenv("OPENROUTER_API_KEY")),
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
    response = httpx.post(
        "https://api.openai.com/v1/responses",
        headers={"Authorization": f"Bearer {api_key}"},
        json={
            "model": os.getenv("OPENAI_MODEL", "gpt-5-mini"),
            "instructions": SYSTEM_PROMPT,
            "input": prompt,
            "max_output_tokens": 512,
        },
        timeout=12,
    )
    response.raise_for_status()
    data = response.json()
    if data.get("output_text"):
        return data["output_text"]
    for item in data.get("output", []):
        for content in item.get("content", []):
            if content.get("type") == "output_text":
                return content.get("text", "")
    raise ProviderError("OpenAI returned no text move.")


def _claude(prompt: str) -> str:
    api_key = _required_env("ANTHROPIC_API_KEY", "Claude")
    response = httpx.post(
        "https://api.anthropic.com/v1/messages",
        headers={
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        },
        json={
            "model": os.getenv("ANTHROPIC_MODEL", "claude-haiku-4-5-20251001"),
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": 30,
            "temperature": 0.1,
        },
        timeout=12,
    )
    response.raise_for_status()
    for block in response.json().get("content", []):
        if block.get("type") == "text":
            return block.get("text", "")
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
            and str(pricing.get("prompt", "")) == "0"
            and str(pricing.get("completion", "")) == "0"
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
        status = error.response.status_code
        message = {401: "API key rejected; check the server configuration", 403: "access denied",
                   400: "model or request configuration rejected", 429: "rate limit or quota exceeded"}.get(status, "provider request failed")
        raise ProviderError(f"{provider} HTTP {status}: {message}") from error
    except errors.APIError as error:
        raise ProviderError(f"{provider} API returned an error (code {error.code}).") from error
    except httpx.HTTPError as error:
        raise ProviderError(f"{provider} connection failed.") from error
    except (KeyError, IndexError, TypeError, ValueError) as error:
        raise ProviderError(f"{provider} returned an unexpected response format.") from error
