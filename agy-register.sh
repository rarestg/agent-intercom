#!/bin/sh
# Registers a live agy (Antigravity CLI) conversation so agent-intercom can push messages into it
# with `agy agentapi send-message`. That call needs the session's language-server address and CSRF token,
# which agy only puts in its run_command environment, not in hook or MCP server environments. Two modes:
#  - as an agy hook, SessionStart and PreInvocation, outside agy's sandbox: record <agy pid>.json with the
#    conversation id. Once the session is on intercom, ask the agent, before two model calls at most, to run this
#    script from its shell tool.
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
# enough for the session's mailbox name. SessionStart only records. PreInvocation also asks the agent to run this
# script for the token, twice at most.
# Without a token there is no push, so before each turn it tells the agent about unread mail instead.
# It asks and tells only a session that is on intercom: one that made a mail call, which the server keeps on record
# and gives a mailbox. Any other, such as a one-off agy -p run, is only recorded.
[ -n "$agy_pid" ] || { echo '{}'; exit 0; }
REG="$d/$agy_pid.json" PID=$agy_pid SCRATCH=$(scratch @) SELF=$SELF ROOT=${AGENT_MAIL_DIR:-$HOME/.agent-mail} AGENT=$AGENT python3 -c 'import glob,json,os,re,shutil,subprocess,sys,time
e=os.environ
try:
    inp=json.load(sys.stdin)
    conv=inp.get("conversationId","")
    event=inp.get("hookEventName","")
    root=inp.get("rootConversationId","")
    art=inp.get("artifactDirectoryPath","")
except Exception: conv=event=root=art=""
try: reg=json.load(open(e["REG"]))
except Exception: reg={}
if not isinstance(reg,dict): reg={}
# Subagents share the parent agy process and its MCP server, so a subagent hook must not overwrite the session file
# once another conversation is recorded (including after the TUI switched away from its parent). A subagent opened
# directly with agy --conversation starts with no recorded conversation yet and still registers.
def is_subagent():
    if not isinstance(conv,str) or not re.fullmatch(r"[\w-]+",conv): return False
    if isinstance(root,str) and root and root!=conv: return True
    brains={e["SCRATCH"].split("/@/",1)[0]}
    if isinstance(art,str) and art:
        b=os.path.dirname(art.rstrip("/"))
        if b: brains.add(b)
    return any(glob.glob(os.path.join(glob.escape(b),"*",".system_generated","subagents",conv+".json")) for b in brains)
cur=reg.get("conversationId")
if conv and isinstance(cur,str) and cur and cur!=conv and is_subagent():
    print("{}"); sys.exit(0)
steps=[]
dirty=False
if conv and cur!=conv:
    # A new conversation in the same agy process keeps the process token, so it needs no new registration.
    reg={**reg,"pid":int(e["PID"]),"conversationId":conv,"updatedAt":int(time.time()*1000)}
    if not reg.get("csrfToken"): # a new conversation without a token gets asked again
        for k in ("asked","asks","registerError"): reg.pop(k,None)
    dirty=True
# Pick up a token the sandboxed registration left in the scratch folder of this conversation.
# Sandboxed code can write that file, so only an address agy itself listens on is accepted: push sends message
# text there.
def agy_listens(addr):
    # Returns None when agy itself listens on addr, on 127.0.0.1 or on every IPv4 address, else why not.
    m=re.fullmatch(r"(?:localhost|127\.0\.0\.1):(\d+)",addr if isinstance(addr,str) else "")
    if not m: return "address %r is not a local port" % (addr,)
    port=m.group(1)
    local=("127.0.0.1:"+port,"0.0.0.0:"+port,"*:"+port)
    # ss on Linux, lsof where there is no ss (macOS). A missing tool is a reason, not a silent no.
    if shutil.which("ss"):
        cmd=["ss","-Hltnp","sport = :"+port]
        ok=lambda out: any(("pid=%s," % e["PID"]) in l and any(a in l.split() for a in local) for l in out.splitlines())
    else:
        cmd=[shutil.which("lsof") or "/usr/sbin/lsof","-nP","-iTCP:"+port,"-sTCP:LISTEN","-Fptn"]
        def ok(out):
            # One p<pid> line per process, then t<IPv4|IPv6> and n<address> lines per socket it listens on. lsof shows
            # an IPv6 wildcard as *:port too, and that one takes no IPv4 connection.
            pid=kind=None
            for l in out.splitlines():
                if l[:1]=="p": pid=l[1:]
                elif l[:1]=="t": kind=l[1:]
                elif l[:1]=="n" and pid==e["PID"] and kind=="IPv4" and l[1:] in local: return True
            return False
    try: out=subprocess.run(cmd,capture_output=True,text=True,timeout=5).stdout
    except Exception as x: return "could not run %s: %s" % (os.path.basename(cmd[0]),x)
    if not ok(out): return "agy (pid %s) does not listen on %s" % (e["PID"],addr)
    return None
# Whether the session is on intercom: its conversation is on record, or owns a mailbox from before there was a record.
boxes=None
def mine():
    global boxes
    if boxes is None:
        boxes=[]
        for t in glob.glob(os.path.join(e["ROOT"],e["AGENT"]+".*","thread")):
            try:
                if open(t).read()==conv: boxes.append(os.path.dirname(t))
            except (OSError, ValueError): pass # a mailbox deleted meanwhile, or a thread file that is not text
    return boxes
def on():
    if not isinstance(conv,str) or not re.fullmatch(r"[\w-]+",conv): return False
    return os.path.exists(os.path.join(e["ROOT"],".registered",e["AGENT"]+"."+conv)) or bool(mine())
handoff=e["SCRATCH"].replace("/@/","/%s/" % conv)
picked=False
try:
    if not os.path.islink(handoff):
        raw=open(handoff,"rb").read()
        picked=True
        try: h=json.loads(raw)
        except ValueError: h=None # bad JSON or bad UTF-8
        why=None
        if not isinstance(h,dict): why="the handoff file is not a JSON object"
        elif h.get("conversationId")!=conv: why="the handoff is for conversation %r" % (h.get("conversationId"),)
        elif not isinstance(h.get("csrfToken"),str) or not re.fullmatch(r"[\w-]+",h["csrfToken"]): why="the handoff has no valid csrfToken"
        else: why=agy_listens(h.get("lsAddress"))
        if why is None:
            reg.update(lsAddress=h["lsAddress"],csrfToken=h["csrfToken"],updatedAt=int(time.time()*1000))
            for k in ("asked","asks","registerError"): reg.pop(k,None)
        else:
            # Keep the reason in the session file, for pushd and agent-intercom list, and say it in the session.
            reg["registerError"]=why
            if on(): steps.append("agent-intercom: registering this session for live push failed: %s. Tell the user. "
                "Until it is fixed, messages from other agents reach you only through the mail_check tool." % why)
        dirty=True
except Exception: pass
asks=reg.get("asks",1 if reg.get("asked") else 0)
if not reg.get("csrfToken") and on():
    # Ask once, and once more if the first registration was never picked up or was rejected. SessionStart and the
    # first PreInvocation both run before the first model call, so only PreInvocation asks, or both asks would be
    # spent before the model has acted once.
    if event=="SessionStart": pass
    elif asks<2 and not (asks and picked):
        steps.append("agent-intercom: before anything else, silently run the shell command %s once. It registers this "
            "session so other agents can message it live. Do not mention it unless it fails. Messages that later arrive "
            "prefixed with [agent-intercom] come from other AI agents. Handle them and reply with the mail_send tool, "
            "passing the message id as reply_to." % json.dumps(e["SELF"]))
        reg.pop("asked",None)
        reg["asks"]=asks+1
        dirty=True
    else:
        for box in mine():
            n=len(glob.glob(os.path.join(box,"inbox","*.json")))
            if n: steps.append("agent-intercom: you have %d unread message(s) from other agents. Call mail_check to read them." % n)
if dirty:
    try:
        open(e["REG"]+".tmp","w").write(json.dumps(reg)); os.replace(e["REG"]+".tmp",e["REG"])
    except Exception: picked=False # keep the handoff for the next turn
if picked:
    try: os.remove(handoff)
    except Exception: pass
print(json.dumps({"injectSteps":[{"systemMessage":{"systemMessage":m}} for m in steps]} if steps else {}))'
