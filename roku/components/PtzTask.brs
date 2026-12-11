sub init()
    m.top.functionName = "loop"
end sub

sub loop()
    port = CreateObject("roMessagePort")
    m.top.observeField("request", port)
    while true
        msg = wait(0, port)
        if type(msg) = "roSGNodeEvent" and msg.getField() = "request"
            req = msg.getData()
            if req <> invalid then m.top.response = send(req)
        end if
    end while
end sub

' One request at a time, 3 s at most: a stop that waits behind a slow move
' would leave the camera turning, so nothing is queued here but the next.
function send(req as object) as object
    out = { id: req.id, path: req.path, code: 0, body: invalid }
    if m.top.base = "" then return out
    xfer = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    xfer.SetPort(port)
    xfer.SetUrl(m.top.base + req.path)
    xfer.RetainBodyOnError(true)
    xfer.AddHeader("Content-Type", "application/json")
    if req.method = "POST"
        body = "{}"
        if req.body <> invalid then body = FormatJson(req.body)
        ok = xfer.AsyncPostFromString(body)
    else
        ok = xfer.AsyncGetToString()
    end if
    if not ok then return out
    msg = wait(3000, port)
    if type(msg) = "roUrlEvent"
        out.code = msg.GetResponseCode()
        text = msg.GetString()
        if text <> invalid and text <> "" then out.body = ParseJson(text)
    else
        xfer.AsyncCancel()
    end if
    return out
end function
