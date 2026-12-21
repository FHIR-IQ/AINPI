"""The manifest's MCP tool list is read from the server's source; check it
agrees with the OpenAPI description and the committed manifest."""
import json
import pathlib
import re

from analysis import build_manifest as M

API_V1 = pathlib.Path(__file__).resolve().parents[2] / "frontend" / "public" / "api" / "v1"


def test_mcp_tools_reads_every_registered_tool():
    tools = M.mcp_tools()
    assert "lookup_npi" in tools
    assert len(tools) == len(set(tools)) == 17


def sandbox_tools():
    """SANDBOX_TOOLS in mcp-server.ts: the tools /api/account/mcp leaves out."""
    m = re.search(r"export const SANDBOX_TOOLS = \[([^\]]*)\]", M.MCP_SERVER_TS.read_text(encoding="utf-8"))
    assert m, "SANDBOX_TOOLS not found in mcp-server.ts"
    return re.findall(r"'([a-z_]+)'", m.group(1))


def test_openapi_lists_the_same_tools():
    spec = json.loads((API_V1 / "openapi.json").read_text())
    tools = M.mcp_tools()
    sandbox = sandbox_tools()
    assert sorted(sandbox) == ["get_interaction_report", "report_interaction"]
    assert sorted(spec["paths"]["/api/mcp"]["post"]["x-ainpi-mcp-tools"]) == sorted(tools)
    account = [t for t in tools if t not in sandbox]
    assert sorted(spec["paths"]["/api/account/mcp"]["post"]["x-ainpi-mcp-tools"]) == sorted(account)


def test_committed_manifest_lists_the_same_tools_and_urls():
    manifest = json.loads((API_V1 / "manifest.json").read_text())
    assert sorted(manifest["mcp"]["tools"]) == sorted(M.mcp_tools())
    assert manifest["api_reference"]["openapi_url"] == "https://ainpi.dev/api/v1/openapi.json"
    for key in ("measures_url", "dq_results_url", "schemas_url"):
        name = manifest[key].removeprefix("https://ainpi.dev/api/v1/")
        assert (API_V1 / name).exists(), key
