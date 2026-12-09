import json
from urllib.request import Request, urlopen


def telegram_sender(token: str, chat: str, message: str) -> bool:
    request = Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=json.dumps({"chat_id": chat, "text": message}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=4) as response:
        return json.load(response).get("ok") is True
