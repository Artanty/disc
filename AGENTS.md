rules: see the bootstrap block below.

Project knowledge lives in the seer knowledge base (migrated from harness
files 2026-12-03): call MCP `seer_search` BEFORE work (goals tagged
`src:safe`), distill decisions/fixes via MCP `seer_save` after. Stub pointer:

seer MCP transport errors (ENOTFOUND/EAI_AGAIN/timeout) are transient
*.twc1.net DNS flakiness — retry up to 3x before concluding anything.

## SEER BOOTSTRAP (know retired 2026-12-04)

rules: knowledge lives in the seer KB — remote MCP {type: http, url: https://seer.twc1.net/mcp,
headers: {Authorization: "Bearer <PRJ_MCP_TOKEN>"}}. On a new machine register that server, then
seer_search "know: agent rules" for the full cross-project rules. Hard rules if seer is unreachable:
env names UPPER_SNAKE_CASE only; never commit unless the owner asks in that message; "-d;" in a
commit message DEPLOYS (owner's decision only); features live in feat (consumers vendor only the
loader); seer transport errors are transient DNS — retry 3x before concluding anything.
