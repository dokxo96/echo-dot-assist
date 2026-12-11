' Camara: shows the IP camera's live video from the local go2rtc bridge.
' Roku plays no RTSP, so the video comes as HLS from go2rtc; the arrows move
' the camera through the bridge's PTZ API. Nothing leaves the LAN.
sub Main(args as dynamic)
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.setMessagePort(port)
    scene = screen.CreateScene("MainScene")
    screen.show()
    while true
        msg = wait(0, port)
        if type(msg) = "roSGScreenEvent" and msg.isScreenClosed() then return
    end while
end sub
