' The bridge (camera/bridge.mjs, same repository) serves the camera as HLS on
' its own port and moves it by ONVIF.  go2rtc itself listens on 127.0.0.1 only
' (its API can add exec: sources), so everything goes through the bridge and
' its token.

sub init()
    m.video = m.top.findNode("video")
    m.video.enableUI = false          ' keys stay with the scene: arrows = PTZ
    m.video.enableTrickPlay = false
    m.video.observeField("state", "onVideoState")

    m.status = m.top.findNode("status")
    m.statusText = m.top.findNode("statusText")
    m.toast = m.top.findNode("toast")
    m.toastText = m.top.findNode("toastText")
    m.toastTimer = m.top.findNode("toastTimer")
    m.toastTimer.observeField("fire", "onToastTimer")
    m.retryTimer = m.top.findNode("retryTimer")
    m.retryTimer.observeField("fire", "startVideo")
    m.holdTimer = m.top.findNode("holdTimer")
    m.holdTimer.observeField("fire", "onHold")
    m.help = m.top.findNode("help")
    m.settings = m.top.findNode("settings")
    m.list = m.top.findNode("settingsList")
    m.list.observeField("itemSelected", "onSettingSelected")

    m.ptz = CreateObject("roSGNode", "PtzTask")
    m.ptz.observeField("response", "onPtzResponse")
    m.ptz.control = "run"
    m.reqId = 0
    m.moving = invalid      ' { x, y } while an arrow is held
    m.presets = []
    m.presetIndex = -1
    m.hasPtz = true

    m.cfg = loadConfig()
    if m.cfg.host = "" or m.cfg.token = ""
        showSettings()
    else
        connect()
    end if
end sub

' ---- settings (kept in the Roku's registry) --------------------------------

function loadConfig() as object
    sec = CreateObject("roRegistrySection", "camara")
    cfg = { host: "", port: "8090", token: "" }
    for each k in cfg
        if sec.Exists(k) then cfg[k] = sec.Read(k)
    end for
    return cfg
end function

sub saveConfig()
    sec = CreateObject("roRegistrySection", "camara")
    for each k in m.cfg
        sec.Write(k, m.cfg[k])
    end for
    sec.Flush()
end sub

function baseUrl() as string
    return "http://" + m.cfg.host + ":" + m.cfg.port
end function

function masked(token as string) as string
    if token = "" then return "(vacío)"
    if Len(token) <= 4 then return "****"
    return "****" + Right(token, 4)
end function

sub showSettings()
    stopMove()
    m.video.control = "stop"
    m.retryTimer.control = "stop"
    m.help.visible = false
    m.status.visible = false
    host = m.cfg.host
    if host = "" then host = "(sin configurar)"
    content = CreateObject("roSGNode", "ContentNode")
    for each t in ["IP del puente: " + host, "Puerto del puente: " + m.cfg.port, "Token: " + masked(m.cfg.token), "Guardar y ver la cámara"]
        item = content.createChild("ContentNode")
        item.title = t
    end for
    m.list.content = content
    m.settings.visible = true
    m.list.setFocus(true)
end sub

sub onSettingSelected()
    i = m.list.itemSelected
    if i = 3
        if m.cfg.host = "" or m.cfg.token = ""
            showToast("Falta la IP o el token del puente")
            return
        end if
        saveConfig()
        m.settings.visible = false
        m.top.setFocus(true)
        connect()
        return
    end if
    keys = ["host", "port", "token"]
    titles = ["IP del puente", "Puerto del puente", "Token del puente"]
    msgs = [
        ["La IP de la computadora donde corre el puente, por ejemplo 192.168.100.20"],
        ["Normalmente 8090"],
        ["Lo imprime el puente al arrancar y está en camera/config.json"]
    ]
    domains = ["alphanumeric", "numeric", "alphanumeric"]
    m.editing = keys[i]
    dlg = CreateObject("roSGNode", "StandardKeyboardDialog")
    dlg.title = titles[i]
    dlg.message = msgs[i]
    dlg.keyboardDomain = domains[i]
    dlg.text = m.cfg[m.editing]
    dlg.buttons = ["Aceptar", "Cancelar"]
    dlg.observeField("buttonSelected", "onDialogButton")
    dlg.observeField("wasClosed", "onDialogClosed")
    m.top.dialog = dlg
end sub

sub onDialogButton()
    dlg = m.top.dialog
    if dlg = invalid then return
    if dlg.buttonSelected = 0
        m.cfg[m.editing] = dlg.text.Trim()
        saveConfig()
    end if
    dlg.close = true
    afterDialog()
end sub

sub onDialogClosed()
    afterDialog()
end sub

sub afterDialog()
    showSettings()
    idx = 0
    if m.editing = "port" then idx = 1
    if m.editing = "token" then idx = 2
    m.list.jumpToItem = idx
end sub

' ---- video --------------------------------------------------------------------

sub connect()
    startVideo()
    ptzRequest("GET", "/api/status", invalid)
    ptzRequest("GET", "/api/presets", invalid)
end sub

sub startVideo()
    m.ptz.base = baseUrl()
    content = CreateObject("roSGNode", "ContentNode")
    ' The bridge rewrites the playlists so every segment carries the token too.
    content.url = baseUrl() + "/api/stream.m3u8?token=" + urlEncode(m.cfg.token)
    content.streamFormat = "hls"
    content.live = true
    content.title = "Cámara"
    m.video.content = content
    m.video.control = "play"
    showStatus("Conectando con el puente en " + m.cfg.host + ":" + m.cfg.port + "…")
end sub

function urlEncode(s as string) as string
    return CreateObject("roUrlTransfer").Escape(s)
end function

sub onVideoState()
    st = m.video.state
    if st = "playing"
        m.status.visible = false
    else if st = "buffering"
        showStatus("Cargando video…")
    else if st = "error" or st = "finished"
        msg = "No llega el video del puente (" + m.cfg.host + ":" + m.cfg.port + "). "
        if m.video.errorMsg <> invalid and m.video.errorMsg <> "" then msg = msg + m.video.errorMsg + ". "
        showStatus(msg + "Reintento en 5 s. ✱ para configurar.")
        m.retryTimer.control = "start"
    end if
end sub

sub showStatus(text as string)
    m.statusText.text = text
    m.status.visible = true
end sub

sub showToast(text as string)
    m.toastText.text = text
    m.toast.visible = true
    m.toastTimer.control = "stop"
    m.toastTimer.control = "start"
end sub

sub onToastTimer()
    m.toast.visible = false
end sub

' ---- PTZ ----------------------------------------------------------------------

sub ptzRequest(method as string, path as string, body as dynamic)
    m.reqId = m.reqId + 1
    m.ptz.request = { id: m.reqId, method: method, path: path, body: body }
end sub

sub onPtzResponse()
    r = m.ptz.response
    if r = invalid then return
    if r.path = "/api/status"
        if r.code = 200 and r.body <> invalid and r.body.ptz = false then m.hasPtz = false
        if r.code = 401 then showToast("El puente rechazó el token: revísalo con ✱")
    else if r.path = "/api/presets"
        if r.code = 200 and type(r.body) = "roArray" then m.presets = r.body
    else if r.code = 409
        m.hasPtz = false
        showToast("Esta cámara no se puede mover desde el puente")
    else if r.code = 401
        showToast("El puente rechazó el token: revísalo con ✱")
    else if r.code = 0
        showToast("El puente no responde")
    end if
end sub

sub startMove(x as integer, y as integer)
    if not m.hasPtz
        showToast("Esta cámara no se puede mover desde el puente")
        return
    end if
    m.moving = { x: x, y: y }
    ptzRequest("POST", "/api/ptz", m.moving)
    m.holdTimer.control = "start"
end sub

sub onHold()
    if m.moving <> invalid then ptzRequest("POST", "/api/ptz", m.moving)
end sub

sub stopMove()
    m.holdTimer.control = "stop"
    if m.moving = invalid then return
    m.moving = invalid
    ptzRequest("POST", "/api/ptz", { stop: true })
end sub

sub gotoPreset(delta as integer)
    if m.presets.Count() = 0
        showToast("No hay posiciones guardadas (guárdalas desde la web app)")
        ptzRequest("GET", "/api/presets", invalid)
        return
    end if
    n = m.presets.Count()
    m.presetIndex = (m.presetIndex + delta + n) mod n
    p = m.presets[m.presetIndex]
    ptzRequest("POST", "/api/presets/goto", { token: p.token })
    name = p.name
    if name = invalid or name = "" then name = "Posición " + Str(m.presetIndex + 1).Trim()
    showToast(name)
end sub

' ---- remote -------------------------------------------------------------------

function onKeyEvent(key as string, press as boolean) as boolean
    if m.settings.visible
        if press and key = "back" and m.cfg.host <> "" and m.cfg.token <> ""
            m.settings.visible = false
            m.top.setFocus(true)
            connect()
            return true
        end if
        return false
    end if

    dirs = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] }
    if dirs.DoesExist(key)
        if press
            d = dirs[key]
            startMove(d[0], d[1])
        else
            stopMove()
        end if
        return true
    end if

    if not press then return false
    if key = "OK"
        m.help.visible = not m.help.visible
        return true
    else if key = "options"
        showSettings()
        return true
    else if key = "rewind"
        gotoPreset(-1)
        return true
    else if key = "fastforward"
        gotoPreset(1)
        return true
    else if key = "replay" or key = "play"
        startVideo()
        return true
    else if key = "back" and m.help.visible
        m.help.visible = false
        return true
    end if
    return false
end function
