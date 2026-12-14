"""Small nonsecret adapters shared by release validation and running diagnosis."""
import json


def command_args(value):
    """Docker may wrap Cmd in [executable, arguments...] or return a JSON array."""
    if isinstance(value, str):
        try:
            decoded = json.loads(value)
            return command_args(decoded) if isinstance(decoded, list) else value.split()
        except json.JSONDecodeError:
            return value.split()
    result = []
    for item in value or []:
        if isinstance(item, list):
            result.extend(str(part) for part in item)
        else:
            result.append(str(item))
    return result
