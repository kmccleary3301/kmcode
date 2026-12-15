const RESET = "\u001b[0m";
const CYAN = "\u001b[1;36m";
const MAGENTA = "\u001b[1;35m";
const YELLOW = "\u001b[33m";
const GREEN = "\u001b[32m";

export const KM_CODE_ANSI_BANNER = [
  `${CYAN}       .-""""-.${RESET}`,
  `${CYAN}      / .    . \\${RESET}     ${MAGENTA}██╗  ██╗███╗   ███╗${RESET}`,
  `${CYAN}     |  |    |  |${RESET}    ${MAGENTA}██║ ██╔╝████╗ ████║${RESET}`,
  `${CYAN}     |    __    |${RESET}    ${MAGENTA}█████╔╝ ██╔████╔██║${RESET}`,
  `${CYAN}      \\  \\__/  /${RESET}     ${MAGENTA}██╔═██╗ ██║╚██╔╝██║${RESET}`,
  `${CYAN}       '-.__.-'${RESET}      ${MAGENTA}██║  ██╗██║ ╚═╝ ██║${RESET}`,
  `                    ${MAGENTA}╚═╝  ╚═╝╚═╝     ╚═╝${RESET}`,
  `  ${YELLOW}»${RESET} KM Code (Pi + OMP Edition)`,
  `  ${YELLOW}»${RESET} ${YELLOW}Runtimes:${RESET} Pi (RPC) & Oh My Pi (OMP)`,
  `  ${YELLOW}»${RESET} ${GREEN}Fork Channel:${RESET} kmccleary3301/kmcode`,
  `  ${YELLOW}»${RESET} ${CYAN}"Serious software, classic hacker spirit"${RESET}`,
].join("\n");
