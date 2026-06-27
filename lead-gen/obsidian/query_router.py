"""
obsidian/query_router.py
───────────────────────
Query Router — intelligently routes user queries to the appropriate discovery engine.

Logic:
  - GMB mode: local service queries (e.g., "Plumbers in Dallas", "best pizza near me")
  - Dork mode: social platform queries (Instagram, X/Twitter, Reddit) or job titles
  - Web mode: broad industry research, general queries for SERP API
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

EngineType = Literal["gmb", "dork", "web"]


@dataclass
class RoutedQuery:
    """Result of query routing."""

    engine: EngineType
    processed_query: str
    dork_string: str | None = None


# Local service keywords → GMB mode
_LOCAL_KEYWORDS = [
    "near",
    "nearby",
    "near me",
    "in ",
    "at ",
    "around",
    "plumber",
    "plumbers",
    "electrician",
    "mechanic",
    "contractor",
    "restaurant",
    "cafe",
    "bar",
    "pizza",
    "sushi",
    "thai",
    "mexican",
    "salon",
    "spa",
    "nail",
    "hair",
    "barber",
    "beauty",
    "dentist",
    "doctor",
    "clinic",
    "hospital",
    "vet",
    "pet",
    "gym",
    "fitness",
    "yoga",
    "pilates",
    "dance",
    "cleaner",
    "cleaning",
    "maid",
    "laundry",
    "landscaper",
    "landscape",
    "gardener",
    "tree",
    "roofer",
    "roofing",
    "hvac",
    "ac ",
    "heating",
    "moving",
    "storage",
    "locksmith",
    "pest",
    "photographer",
    "catering",
    "event",
    "party",
    "tutor",
    "lessons",
    "coach",
    "training",
    "shop",
    "store",
    "boutique",
    "market",
]

# Social platform keywords → Dork mode
_SOCIAL_KEYWORDS = [
    "instagram",
    "x.com",
    "twitter",
    "reddit",
    "linkedin",
    "social media",
    "influencer",
    "content creator",
    "profile",
    "handle",
    "followers",
]

# Job title patterns → Dork mode
_JOB_TITLE_PATTERNS = [
    r"\b(ceo|cto|cfo|coo|cmo|vp|director|manager|lead|specialist|coordinator|analyst|consultant|engineer|developer|designer|marketing|revenue|sales|product|operations)\b",
    r"\b(founder|co-founder|partner|owner|principal)\b",
]

# Web/broad research indicators
_WEB_INDICATORS = [
    "industry",
    "market",
    "trends",
    "report",
    "analysis",
    "statistics",
    "overview",
    "research",
    "insights",
    "best practices",
    "benchmark",
    "growth",
]


def _has_local_intent(query: str) -> bool:
    """Check if query has local service intent."""
    q = query.lower()
    # Check for "in <city>" pattern
    if re.search(r"\bin\s+[a-z]+", q):
        return True
    # Check for location indicators
    for kw in _LOCAL_KEYWORDS:
        if kw in q:
            return True
    return False


def _has_social_intent(query: str) -> bool:
    """Check if query targets social platforms."""
    q = query.lower()
    for kw in _SOCIAL_KEYWORDS:
        if kw in q:
            return True
    return False


def _has_job_title(query: str) -> bool:
    """Check if query contains job titles."""
    q = query.lower()
    for pattern in _JOB_TITLE_PATTERNS:
        if re.search(pattern, q):
            return True
    return False


def _has_web_intent(query: str) -> bool:
    """Check if query is for broad research."""
    q = query.lower()
    for ind in _WEB_INDICATORS:
        if ind in q:
            return True
    return False


def build_social_dork(
    platform: str,
    query: str,
    location: str | None = None,
    include_company: bool = False,
) -> str:
    """
    Build advanced Google Dorking string for social platforms.

    Args:
        platform: Target platform (x, twitter, instagram, reddit, linkedin)
        query: Search query (e.g., job title, keywords)
        location: Optional location filter (e.g., "Dallas", "NYC")
        include_company: If True, adds company/site constraints

    Returns:
        Google Dorking string ready for search
    """
    q = query.strip()

    # Platform-specific site constraints
    platform_sites = {
        "x": "site:x.com",
        "twitter": "site:x.com",
        "instagram": "site:instagram.com",
        "reddit": "site:reddit.com",
        "linkedin": "site:linkedin.com/in",
    }

    site_constraint = platform_sites.get(platform.lower(), "site:x.com")

    # Build the dork string
    parts = [site_constraint]

    # Add query terms
    if q:
        parts.append(f'"{q}"')

    # Add location if provided
    if location:
        parts.append(f'"{location}"')

    # Add company indicator for LinkedIn
    if include_company and platform.lower() == "linkedin":
        parts.append("company")

    return " ".join(parts)


def build_profile_dork(
    platform: str,
    niche: str,
    location: str | None = None,
) -> str:
    """
    Build dork string to find social profiles by niche/location.

    Examples:
        - "site:instagram.com \"digital marketing\" \"Miami\""
        - "site:x.com \"SaaS\" \"founder\" \"Austin\""
    """
    platform_sites = {
        "x": "site:x.com",
        "twitter": "site:x.com",
        "instagram": "site:instagram.com",
        "reddit": "site:reddit.com",
        "linkedin": "site:linkedin.com",
    }

    site = platform_sites.get(platform.lower(), "site:x.com")

    parts = [site, f'"{niche}"']

    if location:
        parts.append(f'"{location}"')

    return " ".join(parts)


def route_query(raw_query: str) -> RoutedQuery:
    """
    Route a raw user query to the appropriate discovery engine.

    Args:
        raw_query: Raw user input string

    Returns:
        RoutedQuery with engine type and processed query
    """
    if not raw_query or not raw_query.strip():
        return RoutedQuery(
            engine="web",
            processed_query="",
            dork_string=None,
        )

    q = raw_query.strip()

    # Priority 1: Social platform intent → Dork mode
    if _has_social_intent(q) or _has_job_title(q):
        # Extract location if present
        location_match = re.search(r"\bin\s+([A-Za-z\s]+?)(?:\s|,|$)", q)
        location = location_match.group(1).strip() if location_match else None

        # Clean query by removing location prefix and platform keywords
        clean_query = re.sub(r"\bin\s+[A-Za-z\s]+", "", q).strip()
        # Remove platform mention for cleaner dork
        for kw in ["instagram", "x.com", "twitter", "reddit", "linkedin"]:
            clean_query = re.sub(
                rf"\b{kw}\b", "", clean_query, flags=re.IGNORECASE
            ).strip()

        # Build dork string
        # Determine target platform from query
        if "instagram" in q.lower():
            platform = "instagram"
        elif "x.com" in q.lower() or "twitter" in q.lower():
            platform = "x"
        elif "reddit" in q.lower():
            platform = "reddit"
        elif "linkedin" in q.lower():
            platform = "linkedin"
        else:
            # Default to X for job titles
            platform = "x"

        dork = build_social_dork(platform, clean_query, location)

        return RoutedQuery(
            engine="dork",
            processed_query=clean_query,
            dork_string=dork,
        )

    # Priority 2: Local service intent → GMB mode
    if _has_local_intent(q):
        # Extract city/location
        location_match = re.search(
            r"\bin\s+([A-Za-z\s]+?)(?:\s*(?:TX|FL|NY|CA|AZ|NV|IL|OH|GA|PA|MI|NC|NJ|VA|WA|MD|MA|TN|IN|MO|SC|AL|Louisiana|Minnesota|Wisconsin|Oregon|Connecticut|Utah|Kentucky|Nevada|Colorado|Oklahoma|New Mexico|Louisiana|Kansas|Nebraska|West Virginia|Maine|New Hampshire|Rhode Island|Montana|Idaho|Hawaii|Alaska|Vermont|Wyoming|Delaware|North Dakota|South Dakota|Louisiana)\b|\s*,|\s*$|\s{2,})",
            q,
            re.IGNORECASE,
        )

        if location_match:
            location = location_match.group(1).strip()
            # Clean query for GMB
            gmb_query = q.replace(location_match.group(0), "").strip()
            # Remove common prefixes
            gmb_query = re.sub(
                r"^(best|top|find|search|looking for)\s+",
                "",
                gmb_query,
                flags=re.IGNORECASE,
            )
        else:
            location = None
            gmb_query = q

        return RoutedQuery(
            engine="gmb",
            processed_query=gmb_query,  # raw text — scraper handles its own encoding
            dork_string=None,
        )

    # Priority 3: Broad research intent → Web mode
    if _has_web_intent(q):
        return RoutedQuery(
            engine="web",
            processed_query=q,
            dork_string=None,
        )

    # Default: Web mode (fallback for ambiguous queries)
    return RoutedQuery(
        engine="web",
        processed_query=q,
        dork_string=None,
    )


# ── CLI Test ───────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    test_queries = [
        "Plumbers in Dallas",
        "Instagram digital marketing Miami",
        "Marketing Director SaaS company",
        "best restaurants in NYC",
        "industry trends 2026 healthcare",
        "site:linkedin.com CEO fintech startup",
        "coffee shop near me",
        "sales manager manufacturing Texas",
    ]

    print("=== Query Router Tests ===\n")
    for q in test_queries:
        result = route_query(q)
        print(f"Query: {q}")
        print(f"  Engine: {result.engine}")
        print(f"  Processed: {result.processed_query}")
        if result.dork_string:
            print(f"  Dork: {result.dork_string}")
        print()
