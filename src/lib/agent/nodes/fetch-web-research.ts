// Copyright (c) 2026 Ankan Ghosh
// All rights reserved.

/**
 * nodes/fetch-web-research.ts
 *
 * Parallel node: fetches general web research about the company's business
 * model, competitive position, and strategic context using Tavily.
 *
 * Distinct from fetch_news: this searches for evergreen analysis content
 * (business model breakdowns, competitive landscape articles, investor theses)
 * rather than recent news. The combination gives both recency (news) and depth
 * (web research) to the downstream analysis nodes.
 *
 * Runs in parallel with fetch_financials and fetch_news.
 */

import { TavilySearch } from "@langchain/tavily";
import { AgentStateType, SearchResult } from "../state";
import { getCachedData } from "../../redis";

export async function fetchWebResearchNode(
  state: AgentStateType
): Promise<Partial<AgentStateType>> {
  const { ticker, companyProfile } = state;

  const companyName = state.companyProfile?.name ?? state.companyName;
  const website = state.website;
  const sector = companyProfile?.sector ?? "";

  // Query targets business fundamentals rather than breaking news, formulated as a question for better Tavily results
  // Emphasize the website as the main anchor
  const query = `What is the business model, competitive advantage, and market position of the company operating at ${website} (name: "${companyName}")${ticker ? ` with ticker ${ticker}` : ''} in the ${sector} sector?`;

  try {
    const tool = new TavilySearch({
      maxResults: 8,
      topic: "general",
      searchDepth: "advanced",
      includeAnswer: false,
      includeRawContent: false,
    });

    const cacheKey = ticker ? `webresearch:${ticker}` : `webresearch:company:${companyName.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const rawResults = await getCachedData(
      cacheKey,
      () => tool.invoke({ query }),
      3600 // 1 hour (reduced from 24 hours to ensure freshness)
    );

    const parsed =
      typeof rawResults === "string" ? JSON.parse(rawResults) : rawResults;

    const resultsArray = Array.isArray(parsed) ? parsed : (parsed.results || []);
    const results: SearchResult[] = resultsArray.map((r: Record<string, unknown>) => ({
      title: (r.title as string) ?? "",
      url: (r.url as string) ?? "",
      content: (r.content as string) ?? "",
      score: typeof r.score === "number" ? r.score : undefined,
    }));

    // Post-filter to remove noise: article must actually mention the ticker or company name
    const companyFirstWord = companyName.split(" ")[0].toLowerCase();
    const searchTarget = ticker ? ticker.toLowerCase() : companyFirstWord;
    
    const filteredResults = results.filter(r => {
      const text = `${r.title} ${r.content}`.toLowerCase();
      return text.includes(searchTarget) || text.includes(companyFirstWord);
    });

    if (filteredResults.length === 0) {
      throw new Error("No web research results found.");
    }

    return { webResearchResults: filteredResults };
  } catch (err) {
    console.error("[fetch_web_research] Error:", err);
    console.warn(`[fetch_web_research] Tavily failed for ${companyName}. Using LLM fallback.`);
    try {
      await new Promise(resolve => setTimeout(resolve, 4000));
      const { invokeStringLLM } = await import("../llm");
      const target = ticker ? `ticker ${ticker}` : `the company ${companyName}`;
      const prompt = `Recall actual real-world facts about the business model, competitive advantage, and market position of ${target} from your training data. Do not hallucinate.
Output strictly in this JSON format:
[
  {"title": "string", "url": "string", "content": "string"}
]
Only output the JSON array. Do not include markdown.`;
      const response = await invokeStringLLM(prompt, { maxTokens: 1500, temperature: 0.2 });
      const text = response.replace(/```json/g, "").replace(/```/g, "");
      const fallbackWeb = JSON.parse(text) as SearchResult[];
      const companyFirstWord = companyName.split(" ")[0].toLowerCase();
      const searchTarget = ticker ? ticker.toLowerCase() : companyFirstWord;
      const filteredFallback = fallbackWeb.filter(r => {
        const txt = `${r.title} ${r.content}`.toLowerCase();
        return txt.includes(searchTarget) || txt.includes(companyFirstWord);
      });
      return { webResearchResults: filteredFallback };
    } catch (fallbackErr) {
      console.error("[fetch_web_research] LLM Fallback failed:", fallbackErr);
    }

    return {
      webResearchResults: [],
      errors: [
        `Web research failed: ${err instanceof Error ? err.message : String(err)}. Competitive analysis will be limited.`,
      ],
    };
  }
}
