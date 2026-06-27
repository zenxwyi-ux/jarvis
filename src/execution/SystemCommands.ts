import { exec } from "child_process";

const DANGEROUS_COMMANDS = [
  "rm -rf", "rm -rf /", "rm -rf ~", "del /f /s", "del /f /s /q",
  "format", "mkfs", "dd if=", ":(){ :|:& };:"
];

export function isDangerousCommand(command: string): boolean {
  const lower = command.toLowerCase();
  return DANGEROUS_COMMANDS.some(d => lower.includes(d));
}

export function isDangerousInput(input: string): boolean {
  const DANGEROUS_ACTIONS = [
    "delete system", "rm -rf /", "rm -rf ~", "del /f /s /q",
    "mkfs", "dd if=", "format c:", ":(){ :|:& };:"
  ];
  const lower = input.toLowerCase();
  return DANGEROUS_ACTIONS.some(d => lower.includes(d));
}

export async function runSystemCommand(command: string): Promise<string> {
  if (!command) return "No command provided, Sir.";

  if (isDangerousCommand(command)) {
    return "Command too dangerous to execute autonomously, Sir.";
  }

  return new Promise((resolve) => {
    exec(command, { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }, (error: Error | null, stdout: string, stderr: string) => {
      if (error) {
        resolve(`Command failed, Sir. ${error.message}`);
      } else {
        const output = stdout || stderr || "Command executed with no output.";
        const truncated = output.length > 3000 ? output.slice(0, 3000) + "\n\n... (truncated)" : output;
        resolve(`Command output:\n\`\`\`\n${truncated}\n\`\`\``);
      }
    });
  });
}
