# Cockpit

En personlig cockpit för Claude Code: en panel bredvid chatten med tre flikar.

- **Projekt**: milstolpar, öppna PR:er, issues per område och vad som väntar på dig (granskningar, blockerade issues, ADR:er som inte är beslutade) i sessionens GitHub-repo. Hämtas med `gh`.
- **Förklara**: animerade förklaringar som Claude ritar som SVG, till exempel hur en funktion fungerar eller vad en ändring gör.
- **Tokens**: kontextfönstret per kategori, tokens per tur, hastigheten i tokens per sekund och varningar för stora verktygsresultat, upprepade läsningar och cache som skrivits om.

Bandet ovanför prompten visar hastigheten för senaste modellanropet (ut-tokens per sekund, räknat från första genererade biten till slutet). Medan ett svar strömmar visas en uppskattning med `~`.

Den har också en sessionsvakt: när en ny, orelaterad uppgift skrivs in i en stor kontext föreslår den att starta en ny session.

Öppna med `/cockpit`, `/cockpit förklara` eller `/cockpit tokens`.

## Installera

I en terminalsession med Claude Code:

```
/plugin install cockpit --marketplace carnufex/cockpit
```

Svara `y` för att lägga till marknadsplatsen och välj sedan scope (user är förvalt).

Från ett skal:

```bash
claude plugin install cockpit --marketplace carnufex/cockpit
```

I Claude-appen, där `/plugin` inte går att köra: klicka på + bredvid promptrutan, välj Plugins, Add marketplace med `carnufex/cockpit` och sedan Add plugin.

## Krav

- Projekt-fliken behöver [GitHub CLI](https://cli.github.com/) (`gh`), inloggat med `gh auth login`.
- Animationerna visas i desktop-appen; i en terminal visas stegen som text.
