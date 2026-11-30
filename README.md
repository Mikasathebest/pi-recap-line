<p align="center"><img src="assets/icon.png" width="96" height="96" alt="pi-recap-line icon"></p>

# pi-recap-line

One line above the [Pi](https://pi.dev) input box that says what this session is for.

```
recap Fix the flaky login test; add a regression test; update the changelog
> _
```

## Why

Come back to a terminal after lunch, or switch between five sessions, and the first question is *what was this one doing?* This package has the agent keep a one-sentence answer up to date and pins it above the input box.

## Quick start

1. Install it:

   ```bash
   pi install npm:pi-recap-line
   # or straight from GitHub
   pi install git:github.com/Mikasathebest/pi-recap-line
   ```

2. Start `pi` (or `/reload`) and give the agent any task.
3. When the run ends, the recap appears above the input box. It is replaced after each later run, and shown again when you resume the session.

It works with no configuration: by default the main agent writes the recap itself, with no extra model call.

## How it works

The package adds a short instruction to the system prompt: end the final reply of every run with

```
Recap: <the session's purpose and current targets; several targets separated by ';'>
```

The newest such line is what you see above the input box. It also stays visible as the last line of the reply.

If you would rather not touch the main agent's prompt, pick a separate model (`/recap model provider/model-id`). That model is then asked for the recap in a small request after every run, from your recent prompts, the previous recap and the end of the last reply; the main agent's prompt and replies are left alone.

## Commands

| Command | Effect |
|---|---|
| `/recap` | Show the current recap and the settings |
| `/recap off` / `/recap on` | Turn the recap off or on |
| `/recap model <provider/model-id>` | Let this model write the recap |
| `/recap model main` | Let the main agent write it again |

Choices made with these commands are remembered.

## Config (optional)

`~/.pi/agent/recap.json`:

```json
{
  "enabled": true,
  "model": "provider/small-model-id",
  "fallbackModel": "provider/other-model-id",
  "allowedProviders": ["provider"]
}
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Show the recap and keep it up to date |
| `model` | the main agent | Model that writes the recap, as `provider/model-id` |
| `fallbackModel` | none | Tried when `model` fails |
| `allowedProviders` | none | Providers the request may go to besides the session's own |

## Good to know

- Written by the main agent, the recap costs about 30 output tokens per run. Written by a separate model, it costs one small request per run.
- If the model leaves the line out or the request fails, the previous recap stays.
- **Privacy:** a separate model receives your recent prompts and the end of the last reply. It must be on the provider your session is already on, unless you list another in `allowedProviders`.

## Remove

```bash
pi remove npm:pi-recap-line
```

## License

MIT © Harry Deng
