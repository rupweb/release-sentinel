// Release Sentinel — reasoning engine.
// Uses OpenAI GPT-5.6 when OPENAI_API_KEY is set; otherwise falls back to a
// deterministic rules engine so the demo runs end-to-end with no credentials.

const VERDICTS = ["GO", "GO_WITH_CAUTION", "NO_GO"];
const SEVERITIES = ["critical", "high", "medium"];
const SOURCES = ["GitHub", "TeamCity", "SonarQube", "Datadog", "Jira", "Octopus"];

const SYSTEM_PROMPT = `You are Release Sentinel, a release-readiness copilot for an engineering team.
You are given aggregated signals for one release candidate: the code diff summary (GitHub),
CI build (TeamCity), static analysis quality gate (SonarQube), production/staging monitoring
(Datadog), issue tracker state (Jira), and deployment history (Octopus Deploy).

Reason across ALL signals — correlations matter more than any single metric. For example:
a reworked subsystem + muted tests in that subsystem + a recent incident in the same area
is far riskier than each signal alone.

Respond with ONLY a JSON object matching this exact contract. Do not add keys and do not
wrap it in Markdown:
{
  "verdict": "GO" | "GO_WITH_CAUTION" | "NO_GO",
  "riskScore": <integer 0-100, higher = riskier>,
  "summary": "<2-3 sentence plain-English assessment>",
  "blockers": [
    { "source": "<TeamCity|SonarQube|Datadog|Jira|Octopus|GitHub>",
      "severity": "critical" | "high" | "medium",
      "evidence": "<the specific signal, with identifiers>",
      "recommendation": "<concrete next step>" }
  ],
  "whatChanged": "<1-2 sentences describing the diff in business terms>",
  "rollbackPlan": "<1-2 sentences: how to roll back, referencing available runbooks>",
  "whoToAsk": ["<person or team, with reason>"]
}`;

function validateBrief(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("assessment is not an object");
  if (!VERDICTS.includes(value.verdict)) throw new Error(`invalid verdict: ${value.verdict}`);
  if (!Number.isInteger(value.riskScore) || value.riskScore < 0 || value.riskScore > 100) {
    throw new Error("riskScore must be an integer from 0 to 100");
  }
  for (const key of ["summary", "whatChanged", "rollbackPlan"]) {
    if (typeof value[key] !== "string" || !value[key].trim()) throw new Error(`${key} must be a non-empty string`);
  }
  if (!Array.isArray(value.blockers) || !Array.isArray(value.whoToAsk)) throw new Error("blockers and whoToAsk must be arrays");
  for (const blocker of value.blockers) {
    if (!SOURCES.includes(blocker.source) || !SEVERITIES.includes(blocker.severity)) {
      throw new Error("blocker has an invalid source or severity");
    }
    if (typeof blocker.evidence !== "string" || typeof blocker.recommendation !== "string") {
      throw new Error("blocker evidence and recommendation must be strings");
    }
  }
  if (!value.whoToAsk.every((person) => typeof person === "string")) throw new Error("whoToAsk must contain strings");
  return value;
}

async function assessWithGpt(signals, apiKey) {
  const model = process.env.OPENAI_MODEL || "gpt-5.6";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(signals) },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI API ${res.status}: ${await res.text()}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("OpenAI response contained no message content");
  const parsed = validateBrief(JSON.parse(content));
  return { ...parsed, engine: model };
}

// Deterministic fallback: scores each source and correlates hotspots with
// muted tests / incidents, mirroring the reasoning the LLM prompt asks for.
export function assessWithRules(signals) {
  const blockers = [];
  let score = 5;

  const { github, teamcity, sonarqube, datadog, jira, octopus } = signals;

  for (const c of sonarqube.conditions.filter((c) => c.status === "ERROR")) {
    const critical = c.metric === "new_vulnerabilities";
    score += critical ? 30 : 15;
    blockers.push({
      source: "SonarQube",
      severity: critical ? "critical" : "high",
      evidence: `Quality gate failed on ${c.metric}: ${c.detail}`,
      recommendation: critical
        ? "Fix the vulnerability before release; it is in newly-changed code."
        : "Raise coverage on the changed code or get an explicit risk sign-off.",
    });
  }

  if (teamcity.mutedTests.length > 0) {
    const overlapping = teamcity.mutedTests.filter((t) =>
      github.hotspots.some((h) => t.toLowerCase().includes(h.split("/").pop().replace(".cs", "").toLowerCase().slice(0, 10)))
    );
    score += 10 + overlapping.length * 10;
    blockers.push({
      source: "TeamCity",
      severity: overlapping.length ? "critical" : "medium",
      evidence: `${teamcity.mutedTests.length} muted test(s): ${teamcity.mutedTests.join(", ")}${overlapping.length ? " — these cover the exact code changed in this release" : ""}`,
      recommendation: "Un-mute and fix these tests; they guard the code being shipped.",
    });
  }

  const warnMonitors = datadog.monitors.filter((m) => m.status !== "OK");
  if (warnMonitors.length) {
    score += warnMonitors.length * 12;
    blockers.push({
      source: "Datadog",
      severity: "high",
      evidence: warnMonitors.map((m) => `${m.name}: ${m.detail}`).join("; "),
      recommendation: "Investigate the staging regression before promoting to production.",
    });
  }

  const openBlockers = jira.issues.filter(
    (i) => i.status !== "Done" && ["Blocker", "Critical"].includes(i.priority)
  );
  for (const i of openBlockers) {
    score += i.priority === "Blocker" ? 25 : 12;
    blockers.push({
      source: "Jira",
      severity: i.priority === "Blocker" ? "critical" : "high",
      evidence: `${i.key} (${i.priority}, ${i.status}): ${i.summary}`,
      recommendation: `Resolve or explicitly defer ${i.key} with sign-off before shipping.`,
    });
  }

  const recentRollback = octopus.lastProdDeploys.find((d) => d.status === "RolledBack");
  if (recentRollback) {
    score += 8;
    blockers.push({
      source: "Octopus",
      severity: "medium",
      evidence: `Recent production rollback of ${recentRollback.release}: ${recentRollback.note}`,
      recommendation: "Confirm this release addresses (and does not repeat) the rollback cause.",
    });
  }

  const changedTerms = github.hotspots
    .flatMap((path) => path.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[/.\\_\s-]/))
    .filter((term) => term.length >= 6)
    .map((term) => term.toLowerCase());
  const incidentOverlap = datadog.recentIncidents.some((incident) => {
    const incidentText = `${incident.title} ${incident.note}`.toLowerCase();
    return changedTerms.some((term) => incidentText.includes(term));
  });
  if (datadog.recentIncidents.length) {
    score += incidentOverlap ? 16 : 8;
    blockers.push({
      source: "Datadog",
      severity: incidentOverlap ? "high" : "medium",
      evidence: datadog.recentIncidents
        .map((i) => `${i.id} (${i.severity}): ${i.title} — ${i.note}`)
        .join("; "),
      recommendation: incidentOverlap
        ? "Require regression coverage and incident-owner sign-off for the overlapping changed area."
        : "Verify the incident's root-cause area has regression coverage in this release.",
    });
  }

  if (github.includesDbMigration) {
    score += 6;
  }

  score = Math.min(100, score);
  const verdict = score >= 60 ? "NO_GO" : score >= 30 ? "GO_WITH_CAUTION" : "GO";

  const severityRank = { critical: 0, high: 1, medium: 2 };
  blockers.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  return {
    verdict,
    riskScore: score,
    summary:
      verdict === "GO"
        ? `Low-risk release: ${github.filesChanged} files changed, all gates green, no open blockers, and monitoring is at baseline. Safe to promote in the scheduled window.`
        : verdict === "GO_WITH_CAUTION"
        ? `Moderate risk: gates are mostly green but ${blockers.length} signal(s) need review before the scheduled window.`
        : `High risk: ${blockers.filter((b) => b.severity === "critical").length} critical signal(s) — including failed gates and open blockers in the exact area this release changes. Recommend holding the release.`,
    blockers,
    whatChanged: `${github.commits} commits, ${github.filesChanged} files (+${github.additions}/−${github.deletions})${github.includesDbMigration ? ", including a DB migration" : ""}. Hotspots: ${github.hotspots.join(", ")}.`,
    rollbackPlan: `Use Octopus runbook "${octopus.runbooks[0]}" to redeploy ${octopus.lastProdDeploys.find((d) => d.status === "Success")?.release ?? "the last good release"}${github.includesDbMigration ? "; note the DB migration must be roll-forward safe or reverted separately" : ""}.`,
    whoToAsk: [
      ...new Set(
        github.notableCommits.map((c) => `${c.author} (authored changes in the release hotspots)`)
      ),
    ].slice(0, 3),
    engine: "rules-fallback (set OPENAI_API_KEY to use GPT-5.6)",
  };
}

export async function assess(signals) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (apiKey) {
    try {
      return await assessWithGpt(signals, apiKey);
    } catch (err) {
      console.error("GPT assessment failed, using rules fallback:", err.message);
      const result = assessWithRules(signals);
      result.engine += ` — GPT call failed: ${err.message}`;
      return result;
    }
  }
  return assessWithRules(signals);
}
