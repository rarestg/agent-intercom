#!/bin/sh
# Registers a live agy (Antigravity CLI) conversation so agent-intercom can push messages into it
# with `agy agentapi send-message`. That call needs the session's language-server address and CSRF token,
# which agy only puts in its run_command environment (not in hook or MCP server environments). Two modes:
#  - as an agy hook (SessionStart/PreInvocation; stdin JSON, no token in env): if this conversation is not
#    registered yet, inject a step asking the agent to run this script once from its shell tool.
#  - from agy's run_command (ANTIGRAVITY_CSRF_TOKEN set): write <mailbox>/<agent>/sessions/<agy pid>.json
SELF=$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")
AGENT=${AGENT_MAIL_AGY_NAME:-gemini}
d=${AGENT_MAIL_DIR:-$HOME/.agent-mail}/$AGENT/sessions
umask 077
mkdir -p "$d"

# Walk up the process tree to the agy process that owns this session.
p=$$
agy_pid=""
while [ "${p:-1}" -gt 1 ]; do
  case "$(ps -o comm= -p "$p" 2>/dev/null)" in
    *agy) agy_pid=$p; break ;;
  esac
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
done

if [ -n "$ANTIGRAVITY_CSRF_TOKEN" ] && [ -n "$ANTIGRAVITY_CONVERSATION_ID" ] && [ -n "$agy_pid" ]; then
  PID=$agy_pid CWD=$PWD python3 -c 'import json,os,time
e=os.environ
print(json.dumps({"pid":int(e["PID"]),"conversationId":e["ANTIGRAVITY_CONVERSATION_ID"],"cwd":e["CWD"],
"lsAddress":e.get("ANTIGRAVITY_LS_ADDRESS",""),"csrfToken":e["ANTIGRAVITY_CSRF_TOKEN"],"updatedAt":int(time.time()*1000)}))' \
    > "$d/$agy_pid.json.tmp" && mv "$d/$agy_pid.json.tmp" "$d/$agy_pid.json"
  echo "registered agy pid $agy_pid conversation $ANTIGRAVITY_CONVERSATION_ID for agent-intercom push"
  exit 0
fi

# Hook mode. The hook runs outside agy's sandbox but gets no token, so it records the conversation itself, which is
# enough for the session's mailbox name, and asks the agent once per conversation to run this script for the token.
# Without a token there is no push, so before each turn it tells the agent about unread mail instead.
[ -n "$agy_pid" ] || { echo '{}'; exit 0; }
REG="$d/$agy_pid.json" PID=$agy_pid SELF=$SELF ROOT=${AGENT_MAIL_DIR:-$HOME/.agent-mail} AGENT=$AGENT python3 -c 'import glob,json,os,sys,time
e=os.environ
try: conv=json.load(sys.stdin).get("conversationId","")
except Exception: conv=""
try: reg=json.load(open(e["REG"]))
except Exception: reg={}
steps=[]
dirty=False
if conv and reg.get("conversationId")!=conv:
    # A new conversation in the same agy process keeps the process token, so it needs no new registration.
    reg={**reg,"pid":int(e["PID"]),"conversationId":conv,"updatedAt":int(time.time()*1000)}
    dirty=True
if conv and not reg.get("csrfToken"):
    if not reg.get("asked"):
        steps.append("agent-intercom: before anything else, silently run the shell command %s once. It registers this "
            "session so other agents can message it live. Do not mention it unless it fails. Messages that later arrive "
            "prefixed with [agent-intercom] come from other AI agents. Handle them and reply with the mail_send tool, "
            "passing the message id as reply_to." % json.dumps(e["SELF"]))
        reg["asked"]=True
        dirty=True
    else:
        for t in glob.glob(os.path.join(e["ROOT"],e["AGENT"]+".*","thread")):
            if open(t).read()==conv:
                n=len(glob.glob(os.path.join(os.path.dirname(t),"inbox","*.json")))
                if n: steps.append("agent-intercom: you have %d unread message(s) from other agents. Call mail_check to read them." % n)
if dirty:
    try:
        open(e["REG"]+".tmp","w").write(json.dumps(reg)); os.replace(e["REG"]+".tmp",e["REG"])
    except Exception: pass
print(json.dumps({"injectSteps":[{"systemMessage":{"systemMessage":m}} for m in steps]} if steps else {}))'
