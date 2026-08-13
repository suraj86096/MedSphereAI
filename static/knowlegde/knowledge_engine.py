import json
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent

KB_PATH = BASE_DIR / "knowledge_base.json"


def load_knowledge_base():

    with open(
        KB_PATH,
        "r",
        encoding="utf-8"
    ) as file:

        return json.load(file)


KNOWLEDGE_BASE = load_knowledge_base()


def normalize_text(text):

    return (
        text
        .lower()
        .strip()
    )


def find_guidance(
    complaint,
    risk_level
):

    text = normalize_text(
        complaint
    )


    results = []


    for item in KNOWLEDGE_BASE:

        # Only use matching risk level
        if (
            item["risk_level"].upper()
            != risk_level.upper()
        ):
            continue


        matched = False


        for keyword in item["keywords"]:

            if keyword.lower() in text:

                matched = True

                break


        if matched:

            results.append(item)


    return results