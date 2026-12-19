"""Host the same interactive dashboard as a Streamlit custom component."""
from collections import OrderedDict
from pathlib import Path
import logging

import streamlit as st
import streamlit.components.v1 as components

ROOT = Path(__file__).resolve().parent
st.set_page_config(page_title="Crisis Room of Control (CRC)", layout="wide",
                   page_icon=str(ROOT / "static/media/crc-mark.webp"))
st.html("""<style>
[data-testid="stHeader"],[data-testid="stToolbar"]{display:none}
[data-testid="stMain"]{overflow:hidden}
[data-testid="stMainBlockContainer"] [data-testid="stVerticalBlock"]{gap:0}
[data-testid="stMainBlockContainer"]{padding:0;max-width:none}
/* A fragment rerun marks this interactive frame stale during each request.
   Keep it visible while the next simulation update is in flight. */
[data-testid="stElementContainer"]:has(iframe[title$="crc"]),
iframe[title$="crc"]{opacity:1!important;transition:none!important;filter:none!important}
iframe[title$="crc"]{display:block;height:100dvh!important;border:0}
</style>""")
dashboard = components.declare_component("crc", path=ROOT / "static")
state = st.session_state
if "runs" not in state:
    state.runs = OrderedDict()
    state.people = []
    state.reply = None


def handle_requests():
    # Mount the workspace before importing the simulation and model dependencies.
    from runtime import execute

    batch = state.console
    if not isinstance(batch, dict) or not isinstance(batch.get("items"), list):
        return
    answers = []
    for item in batch["items"][:32]:
        try:
            answers.append(execute(item, state.runs, state.people))
        except (ValueError, KeyError, TypeError) as exc:
            answers.append({"error": str(exc)})
        except Exception:
            logging.exception("Console request failed")
            answers.append({"error": "Could not complete this request. Check the server log."})
    state.reply = {"id": batch["id"], "answers": answers}


@st.fragment
def console():
    dashboard(key="console", on_change=handle_requests, reply=state.reply, default=None)


console()
