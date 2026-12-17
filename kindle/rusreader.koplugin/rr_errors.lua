-- RusReader for KOReader: every error the plugin can show, with a code, what happened and what to do.
-- An error is a table { code = "RR-SYNC-401", detail = "technical text", step = "words" }.
-- Errors.text(err) gives the message for the screen; the log gets Errors.line(err).
local Errors = {}

Errors.CATALOGUE = {
    ["RR-PIN-01"] = { "Wrong PIN.", "Type the PIN you use on the website." },
    ["RR-PIN-02"] = { "The key vault on this Kindle has no sync key.", "Update the plugin (Updates and help → Check for updates); the vault comes with it." },
    ["RR-NET-01"] = { "Could not reach the internet.", "Check that Wi-Fi is on and connected, then try again." },
    ["RR-NET-02"] = { "The connection timed out.", "The Wi-Fi may be weak. Try again in a moment." },
    ["RR-SYNC-401"] = { "The cloud refused the sync key.", "Unlock again with your PIN (RusReader tab → Unlock with your PIN). If it keeps happening, the GitHub token in the vault has expired: renew it on the website." },
    ["RR-SYNC-409"] = { "Another device kept saving at the same moment.", "Just sync again." },
    ["RR-SYNC-5XX"] = { "The cloud had a problem.", "Try again in a few minutes. If it keeps happening, send the log." },
    ["RR-SYNC-HTTP"] = { "The cloud answered with an unexpected status.", "Try again; if it keeps happening, send the log." },
    ["RR-SYNC-BAD"] = { "The cloud's answer could not be read.", "Try again; if it keeps happening, send the log." },
    ["RR-SYNC-ENC"] = { "Your changes could not be packed for sending.", "Send the log; your changes stay saved on the Kindle." },
    ["RR-GH-401"] = { "GitHub refused the token.", "The token has expired or was revoked: renew it, or add a GITHUB_DISPATCH_TOKEN secret to the Supabase function." },
    ["RR-GH-403"] = { "GitHub does not let this token start the story job.", "Add a GITHUB_DISPATCH_TOKEN secret (a token with Actions: read and write on the RusReader repository) to the Supabase function 'leximeter-sync'. Until then the schedule makes stories." },
    ["RR-GH-404"] = { "GitHub could not find the story job.", "The workflow file daily_kindle.yml may have been renamed or Actions turned off." },
    ["RR-GH-422"] = { "GitHub did not accept the request.", "The story job's inputs may have changed. Send the log." },
    ["RR-GH-ERR"] = { "GitHub did not start the story job.", "Try again later; the schedule makes stories anyway." },
    ["RR-GH-JOB"] = { "The story job on GitHub failed.", "RusReader tries again in 20 minutes. If it keeps failing, send the log (it names the GitHub run)." },
    ["RR-GH-PIN"] = { "The story job could not unlock your keys: the GitHub secret VAULT_PIN is missing.", "On GitHub: RusReader repository → Settings → Secrets and variables → Actions → New repository secret, name VAULT_PIN, value = your PIN." },
    ["RR-GH-SLOW"] = { "The story job is taking much longer than usual.", "It may still finish: RusReader checks again on the next sync. GitHub may be busy." },
    ["RR-STORY-01"] = { "No stories are ready yet.", "Use Make a story now, wait a few minutes, then Sync now." },
    ["RR-STORY-02"] = { "The story page could not be written on the Kindle.", "The Kindle may be full. Free some space and try again." },
    ["RR-STORY-03"] = { "KOReader could not open the story.", "Try again; if it keeps happening, send the log." },
    ["RR-STORY-04"] = { "The page could not be redrawn with the new word statuses.", "Your change is saved. Turn the page or reopen the story." },
    ["RR-DOC-01"] = { "The About Rus Reader document could not be opened.", "Update the plugin (Updates and help → Check for updates) and try again; if it keeps happening, send the log." },
    ["RR-SAVE-01"] = { "Your changes could not be saved on the Kindle.", "The Kindle may be full. Free some space; until then changes are kept only until KOReader closes." },
    ["RR-LOAD-01"] = { "The saved RusReader data on this Kindle could not be read.", "It was set aside; sync again to get your stories and words back." },
    ["RR-SET-01"] = { "That setting could not be changed.", "Send the log." },
    ["RR-UPD-01"] = { "Could not check for updates.", "Check Wi-Fi and try again." },
    ["RR-UPD-02"] = { "The update did not install. Nothing was changed.", "Try again; if it keeps happening, send the log." },
    ["RR-UPD-03"] = { "Could not go back to the previous version.", "There may be no previous version kept yet." },
    ["RR-LOG-01"] = { "The log could not be sent.", "Check Wi-Fi and try again." },
    ["RR-STACK-01"] = { "No mail account is set up on this Kindle.", "RusReader tab → KindleStack → Mail account: your email address and an app password (Gmail, Outlook and iCloud need an app password, not your normal one)." },
    ["RR-STACK-02"] = { "The Kindle's My Clippings file was not found.", "Highlight something in a Kindle book first (highlights made inside KOReader are not in that file). If you already synced your notes before, this only means there is nothing new to read." },
    ["RR-STACK-03"] = { "Could not connect to the mail server.", "Check that Wi-Fi is on and that the mail server name is right (KindleStack → Mail account). Some mail services need IMAP switched on in their settings." },
    ["RR-STACK-04"] = { "The mail server refused the email address or password.", "Gmail, Outlook and iCloud need an app password, not your normal password: make one in your account's security settings, then enter it again (KindleStack → Mail account)." },
    ["RR-STACK-05"] = { "The mail server gave an error.", "Read the message below. Try again in a while; if the folder name was changed, it must be INBOX." },
    ["RR-STACK-06"] = { "A message from the mail server or the cloud could not be understood.", "Try again; if it keeps happening, send the log." },
    ["RR-STACK-07"] = { "A KindleStack file could not be saved on the Kindle.", "The Kindle may be full. Free some space and try again." },
    ["RR-BUG-01"] = { "Something went wrong inside RusReader.", "Send the log so it can be fixed. Your data is safe." },
}

function Errors.new(code, detail, step)
    return { code = code, detail = detail and tostring(detail) or nil, step = step }
end

function Errors.is(err) return type(err) == "table" and type(err.code) == "string" end

-- A failed request (no status) → network error code
function Errors.network(detail, step)
    local d = tostring(detail or "")
    local code = d:lower():find("timeout", 1, true) and "RR-NET-02" or "RR-NET-01"
    return Errors.new(code, d, step)
end

-- An HTTP status from the sync function → error
function Errors.http(code, detail, step)
    if code == 401 then return Errors.new("RR-SYNC-401", detail, step) end
    if code == 409 then return Errors.new("RR-SYNC-409", detail, step) end
    if type(code) == "number" and code >= 500 then return Errors.new("RR-SYNC-5XX", "HTTP " .. code .. (detail and (": " .. detail) or ""), step) end
    return Errors.new("RR-SYNC-HTTP", "HTTP " .. tostring(code) .. (detail and (": " .. detail) or ""), step)
end

-- GitHub's answer to "run the story job"
function Errors.github(status, message)
    local code = ({ [401] = "RR-GH-401", [403] = "RR-GH-403", [404] = "RR-GH-404", [422] = "RR-GH-422" })[status] or "RR-GH-ERR"
    return Errors.new(code, "HTTP " .. tostring(status) .. ((message and message ~= "") and (": " .. tostring(message)) or ""))
end

function Errors.text(err)
    if not Errors.is(err) then err = Errors.new("RR-BUG-01", err) end
    local c = Errors.CATALOGUE[err.code] or { "Unknown problem.", "Send the log." }
    local out = c[1] .. "\n\n" .. c[2] .. "\n\nError " .. err.code
    if err.step then out = out .. " (" .. err.step .. ")" end
    if err.detail and err.detail ~= "" then out = out .. "\n" .. err.detail:sub(1, 300) end
    return out
end

function Errors.line(err)
    if not Errors.is(err) then return "RR-BUG-01 " .. tostring(err) end
    return err.code .. (err.step and (" [" .. err.step .. "]") or "") .. " " .. ((Errors.CATALOGUE[err.code] or {})[1] or "") ..
        (err.detail and (" | " .. err.detail) or "")
end

return Errors
