"""Display directory for the embedded US universe; never used in trading rules."""
from functools import lru_cache
import json
from pathlib import Path


@lru_cache(maxsize=1)
def directory():
    with Path(__file__).with_name("stock_directory.json").open(encoding="utf-8") as src:
        return json.load(src)


def stock_label(symbol):
    name, sector = directory().get(symbol, ("中文名待核实", "行业待核实"))
    return f"{symbol} · {name} · {sector}"
