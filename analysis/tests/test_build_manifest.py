"""The manifest's MCP tool list is read from the server's source; check it
agrees with the OpenAPI description and the committed manifest."""
import json
import pathlib

from analysis import build_manifest as M

API_V1 = pathlib.Path(__file__).resolve().parents[2] / "frontend" / "public" / "api" / "v1"


def test_mcp_tools_reads_every_registered_tool():
    tools = M.mcp_tools()
    assert "lookup_npi" in tools
    assert len(tools) == len(set(tools)) == 17


def test_openapi_lists_the_same_tools():
    spec = json.loads((API_V1 / "openapi.json").read_text())
    for path in ("/api/mcp", "/api/account/mcp"):
        assert sorted(spec["paths"][path]["post"]["x-ainpi-mcp-tools"]) == sorted(M.mcp_tools())


def test_committed_manifest_lists_the_same_tools_and_urls():
    manifest = json.loads((API_V1 / "manifest.json").read_text())
    assert sorted(manifest["mcp"]["tools"]) == sorted(M.mcp_tools())
    assert manifest["api_reference"]["openapi_url"] == "https://ainpi.dev/api/v1/openapi.json"
    for key in ("measures_url", "dq_results_url", "schemas_url"):
        name = manifest[key].removeprefix("https://ainpi.dev/api/v1/")
        assert (API_V1 / name).exists(), key
