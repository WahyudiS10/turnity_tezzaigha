"""
OAI-PMH client for harvesting academic metadata from repositories.
Stores harvested records into the local `documents` table so they can
be cross-checked by the TF-IDF matcher on subsequent queries.
"""
from __future__ import annotations

import asyncio
import logging
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import List, Optional
from urllib.parse import urljoin, urlencode

import httpx

from config import get_settings

settings = get_settings()
log = logging.getLogger("oai_pmh")


@dataclass
class OaiPmhRecord:
    identifier: str
    title: str = ""
    author: str = ""
    year: Optional[int] = None
    url: str = ""
    abstract: str = ""
    doi: Optional[str] = None

    def to_document_fields(self):
        return {
            "title": self.title or self.identifier,
            "author": self.author or None,
            "year": self.year,
            "is_public": True,
            "source_type": "oai_pmh",
            "text": self.abstract,
        }


def parse_oai_xml(raw: bytes) -> List[OaiPmhRecord]:
    """Parse an OAI-PMH response into a list of records."""
    records: List[OaiPmhRecord] = []
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as e:
        log.warning("OAI-PMH XML parse failed: %s", e)
        return records

    # OAI-PMH XML has namespace; use local-name matching
    for record_el in root.iter():
        if record_el.tag.endswith("}record") or record_el.tag == "record":
            rec = OaiPmhRecord(identifier="")
            for child in record_el:
                tag = child.tag.split("}")[-1]
                if tag == "header":
                    for hchild in child:
                        htag = hchild.tag.split("}")[-1]
                        if htag == "identifier":
                            rec.identifier = (hchild.text or "").strip()
                        elif htag == "dateModified":
                            pass  # ignore
                elif tag == "metadata":
                    # Walk into record's metadata (often OAI-DC or qualified DC)
                    for mchild in child.iter():
                        mtag = mchild.tag.split("}")[-1]
                        if mtag == "title":
                            rec.title = (mchild.text or "").strip()
                            break
                    for mchild in child.iter():
                        mtag = mchild.tag.split("}")[-1]
                        if mtag in ("author", "creator"):
                            rec.author = (mchild.text or "").strip()
                            break
                    for mchild in child.iter():
                        mtag = mchild.tag.split("}")[-1]
                        if mtag in ("date", "issued"):
                            txt = (mchild.text or "").strip()
                            if txt:
                                import re
                                m = re.search(r"\d{4}", txt)
                                if m:
                                    rec.year = int(m.group())
                            break
                    for mchild in child.iter():
                        mtag = mchild.tag.split("}")[-1]
                        if mtag in ("abstract", "description"):
                            rec.abstract = (mchild.text or "").strip()
                            break
                    for mchild in child.iter():
                        mtag = mchild.tag.split("}")[-1]
                        if mtag in ("identifier", "id"):
                            txt = (mchild.text or "").strip()
                            if txt.startswith("10."):
                                rec.doi = txt
                            elif "http" in txt:
                                rec.url = txt
                            break
            if rec.identifier:
                records.append(rec)
    return records


async def harvest_oai_pmh(
    base_url: str,
    set: str = "",
    from_date: str = "",
    until_date: str = "",
    max_records: int = 50,
) -> List[OaiPmhRecord]:
    """
    Harvest up to `max_records` from an OAI-PMH endpoint.
    base_url: e.g. https://openarchive.org/oai?verb=Identify
    set: optional OAI set (e.g. "epc:article")
    """
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0), follow_redirects=True) as client:
        # Build list request
        params = {"verb": "ListRecords", "metadataPrefix": "oai_dc"}
        if set:
            params["set"] = set
        if from_date:
            params["from"] = from_date
        if until_date:
            params["until"] = until_date

        all_records: List[OaiPmhRecord] = []
        resumption_token: Optional[str] = None

        for _ in range(max(max_records // 20, 1)):  # up to N pages
            if resumption_token:
                params["resumptionToken"] = resumption_token
            url = urljoin(base_url, "") + "?" + urlencode(params) if "?" not in base_url else base_url + "&" + urlencode(params)
            resp = await client.get(url)
            resp.raise_for_status()
            records = parse_oai_xml(resp.content)
            all_records.extend(records)

            # Check for resumptionToken in XML
            root = ET.fromstring(resp.content)
            res_el = root.find(".//resumptionToken")
            if res_el is not None and res_el.text and res_el.text.strip() and len(all_records) < max_records:
                resumption_token = res_el.text.strip()
            else:
                break

        return all_records[:max_records]


async def harvest_and_index(records: List[OaiPmhRecord], session) -> int:
    """Store OAI-PMH records as local documents for matching."""
    from models import Document

    created = 0
    for rec in records:
        # Skip if identifier already exists
        existing = session.query(Document).filter(
            (Document.title == rec.identifier) | (Document.uuid == rec.identifier)
        ).first()
        if existing:
            continue
        doc = Document(
            title=(rec.title or rec.identifier)[:500],
            author=(rec.author or "")[:255] or None,
            year=rec.year,
            is_public=True,
            source_type="oai_pmh",
        )
        session.add(doc)
        session.flush()  # get doc.id
        text = rec.abstract or ""
        if text:
            from document_processor import index_document
            await index_document(text, doc.id, session)
        created += 1
    return created


if __name__ == "__main__":
    # Demo against CORE.ac.uk OAI endpoint
    async def _demo():
        records = await harvest_oai_pmh(
            base_url="https://api.core.ac.uk/oai",
            max_records=10,
        )
        for r in records:
            print(r.identifier, "|", r.title[:60])
        print(f"Harvested {len(records)} records")

    asyncio.run(_demo())
