"""Σ0 reference implementation v0.1 — the generation-notation layer of an
AI-native programming language. Diagnostics default to English;
set_lang("ja") switches them to Japanese."""
from .checker import check
from .errors import SigmaError, get_lang, set_lang
from .interp import Err, Interpreter, Ok, display
from .parser import parse

__version__ = "0.1.0"
__all__ = ["parse", "check", "Interpreter", "Ok", "Err", "display",
           "SigmaError", "set_lang", "get_lang", "__version__"]
