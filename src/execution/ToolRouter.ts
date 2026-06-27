import type { ChatMessage } from "../types";
import type { ModelRouter } from "../command/ModelRouter";

export type ToolHandler = (tool: string, args: Record<string, unknown>, context: string) => Promise<string>;

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, { type: string; description: string; required?: boolean }>;
}

export function getToolDefinitions(): ToolDefinition[] {
  return [
    {
      name: "web_search",
      description: "Search the web for information",
      parameters: { query: { type: "string", description: "Search query", required: true } }
    },
    {
      name: "web_scrape",
      description: "Extract content from a URL",
      parameters: { url: { type: "string", description: "The full URL", required: true } }
    },
    {
      name: "file_read",
      description: "Read a file from the local system",
      parameters: { path: { type: "string", description: "File path", required: true } }
    },
    {
      name: "file_write",
      description: "Create or overwrite a file",
      parameters: {
        path: { type: "string", description: "File path", required: true },
        content: { type: "string", description: "File content", required: true }
      }
    },
    {
      name: "file_list",
      description: "List files in a directory",
      parameters: { path: { type: "string", description: "Directory path" } }
    },
    {
      name: "memory_search",
      description: "Search stored memories",
      parameters: { query: { type: "string", description: "Search terms", required: true } }
    },
    {
      name: "memory_save",
      description: "Save something to memory",
      parameters: {
        content: { type: "string", description: "Content to remember", required: true },
        category: { type: "string", description: "Category (default: general)" }
      }
    },
    {
      name: "lead_gen",
      description: "Find business leads for an industry",
      parameters: {
        industry: { type: "string", description: "Industry to search", required: true },
        location: { type: "string", description: "Location (city, state)" },
        limit: { type: "number", description: "Number of leads (default 10)" }
      }
    },
    {
      name: "open_browser",
      description: "Open the web browser",
      parameters: { url: { type: "string", description: "URL to open, or 'default' for Google" } }
    },
    {
      name: "generate_pdf",
      description: "Convert a markdown file to PDF",
      parameters: {
        markdown_path: { type: "string", description: "Input .md file path", required: true },
        output_path: { type: "string", description: "Desired .pdf path" }
      }
    }
  ];
}

export function formatToolList(): string {
  return getToolDefinitions()
    .map(t => `- ${t.name}(${Object.entries(t.parameters).map(([k, v]) => `${k}${v.required ? "" : "?"}`).join(", ")}) — ${t.description}`)
    .join("\n");
}
