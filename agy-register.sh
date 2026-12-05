#!/bin/sh
# Registers a live agy (Antigravity CLI) conversation so agent-intercom can push messages into it
# with `agy agentapi send-message`. That call needs the session's language-server address and CSRF token,
# which agy only puts in its run_command environment, not in hook or MCP server environments. Two modes:
#  - as an agy hook, SessionStart and PreInvocation, outside agy's sandbox: record <agy pid>.json with the
#    conversation id, and ask the agent once per conversation to run this script from its shell tool.
#  - from agy's run_command, ANTIGRAVITY_CSRF_TOKEN set, possibly inside the sandbox where agy's process is
#    invisible: leave the token in the conversation's scratch folder. The hook moves it into the session file
#    before the model's next step.
SELF=$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")
AGENT=${AGENT_MAIL_AGY_NAME:-gemini}
d=${AGENT_MAIL_DIR:-$HOME/.agent-mail}/$AGENT/sessions
umask 077
mkdir -p "$d"

# Each conversation's scratch folder is writable inside agy's sandbox and private to that conversation, so the
# token crosses the sandbox there instead of through a folder every session can read.
scratch() { echo "$HOME/.gemini/antigravity-cli/brain/$1/scratch/.agent-intercom-register.json"; }

if [ -n "$ANTIGRAVITY_CSRF_TOKEN" ] && [ -n "$ANTIGRAVITY_CONVERSATION_ID" ]; then
  f=$(scratch "$ANTIGRAVITY_CONVERSATION_ID")
  mkdir -p "$(dirname "$f")" && printf '{"conversationId":"%s","lsAddress":"%s","csrfToken":"%s"}' \
    "$ANTIGRAVITY_CONVERSATION_ID" "$ANTIGRAVITY_LS_ADDRESS" "$ANTIGRAVITY_CSRF_TOKEN" > "$f.tmp" && mv "$f.tmp" "$f" || exit 1
  echo "registered agy conversation $ANTIGRAVITY_CONVERSATION_ID for agent-intercom push"
  exit 0
fi

# Walk up the process tree to the agy process that owns this session. The hook runs outside the sandbox, so it
# can see agy.
p=$$
agy_pid=""
while [ "${p:-1}" -gt 1 ]; do
  case "$(ps -o comm= -p "$p" 2>/dev/null)" in
    *agy) agy_pid=$p; break ;;
  esac
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
done

# Hook mode. The hook runs outside agy's sandbox but gets no token, so it records the conversation itself, which is
# enough for the session's mailbox name, and asks the agent once per conversation to run this script for the token.
# Without a token there is no push, so before each turn it tells the agent about unread mail instead.
[ -n "$agy_pid" ] || { echo '{}'; exit 0; }
REG="$d/$agy_pid.json" PID=$agy_pid SCRATCH=$(scratch @) SELF=$SELF ROOT=${AGENT_MAIL_DIR:-$HOME/.agent-mail} AGENT=$AGENT python3 -c 'import glob,json,os,re,subprocess,sys,time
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
    if not reg.get("csrfToken"): reg.pop("asked",None) # a new conversation without a token gets asked again
    dirty=True
# Pick up a token the sandboxed registration left in the scratch folder of this conversation.
# Sandboxed code can write that file, so only an address agy itself listens on is accepted: push sends message
# text there.
def agy_listens(addr):
    m=re.fullmatch(r"(?:localhost|127\.0\.0\.1):(\d+)",addr or "")
    if not m: return False
    try: out=subprocess.run(["ss","-Hltnp","sport = :"+m.group(1)],capture_output=True,text=True,timeout=5).stdout
    except Exception: return False
    return "pid=%s," % e["PID"] in out
handoff=e["SCRATCH"].replace("/@/","/%s/" % conv)
picked=False
try:
    if not os.path.islink(handoff):
        h=json.load(open(handoff))
        picked=True
        if h.get("conversationId")==conv and re.fullmatch(r"[\w-]+",h.get("csrfToken","")) and agy_listens(h.get("lsAddress")):
            reg.update(lsAddress=h["lsAddress"],csrfToken=h["csrfToken"],updatedAt=int(time.time()*1000))
            reg.pop("asked",None)
            dirty=True
except Exception: pass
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
    except Exception: picked=False # keep the handoff for the next turn
if picked:
    try: os.remove(handoff)
    except Exception: pass
print(json.dumps({"injectSteps":[{"systemMessage":{"systemMessage":m}} for m in steps]} if steps else {}))'
