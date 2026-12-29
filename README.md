# Extrusion Peeper

[Releases and what changed in them](https://github.com/Klaster1/extrusion-peeper/releases)

Your printer camera shoots at 0.3fps 1mpx, preventing you from obsessing over every little detail of your printer extrusion? You like HOT print chambers at the tip of your fingers? Don't enjoy switching between three apps to monitor a print? Then this is for you!

On a more serious note, Extrusion Peeper does two things:

1. Relays RTSP LAN camera stream to a web page that you can plug into Orca Slicer.
2. Gives an optional overlay with sensor readings: chamber temperature, AMS humidity, or whatever else your sensors measure.

![Screenshot of how this works](screenshot.png)

# Why

Last year I bought my first printer - a P1S - and very quickly discovered how bad the stock camera was and how important chamber temp was important for filaments like ASA. I got whatever was available at my local hardware store - a Tapo C110 camera and a T310 sensor - and integrated into the slicer, all to a great success and utility. People expressed interest in a more polished solution than watching the stream with VLC, so I decided to share.

# How to

1. Get a Tplink/Tapo camera and set it up to stream over LAN. You'll need the camera host (like an IP - 192.168.1.20), camera login, and password.
2. Get a Tplink/Tapo temperature and humidity sensor and place it somewhere in the print chamber, and another one in the dry box if you like. A Bambu Lab AMS needs no extra sensor, see [AMS](#ams).
3. Install [Node.js](https://nodejs.org) 26.13 or newer, then npm 12 with `npm install -g npm@12`. This works the same on Windows, Linux and macOS.
4. Open the [latest release](https://github.com/Klaster1/extrusion-peeper/releases/latest), download "Source code (zip)" and unpack it to where you want to keep it. Open a terminal in that folder and run `npm install`, then `npm run start`. npm 12 only runs the install script of `ffmpeg-static`, which downloads FFmpeg for your OS.
5. The app will print "You can now peep at extrusions over at: http://localhost:2024". Navigate to the link. Keep the terminal open, because closing it stops the peeper.
6. Click on the "Settings" button in the top-left corner, enter the camera host, login and password in the "Camera" tab, then click "Save". If the camera is online, you'll observe the footage. The same tab sets how the video fits the page: whole, cropped to fill it, or stretched.
7. To get readings from Tapo sensors, open `settings.json` in a text editor and put your Tapo account into `login` and `password`, because the settings dialog doesn't have these. The app prints where the file is when it starts, and picks up the change when you save it.
8. In the "Sensors" tab, click "Add sensor" for each readout you want. Pick the sensor, whether it shows temperature or humidity, a label and an icon, then click "Save". The same sensor can be added twice to show both. Drag sensors by their handles to reorder the overlay.
9. To use with Orca Slicer 2.5 or newer, put the peeper into its own tab with the Web Tabs plugin:
   1. Go to "File" > "Plugins", click "Browse plugins" and install "Web Tabs" by Berten. The plugin catalog needs you to sign in to an Orca Cloud account.
   2. Run the plugin's "Manage web tabs" action and add a tab titled "Extrusion Peeper" with the URL "http://localhost:2024" (or whatever you have). This is saved to the plugin's `tabs.json`:

      ```json
      [
        {
          "title": "Extrusion Peeper",
          "url": "http://localhost:2024"
        }
      ]
      ```

   3. Reload the plugin in the Plugins dialog or restart Orca, and the "Extrusion Peeper" tab appears next to "Device".

   On older Orca versions, go to "Device", click on "Camera settings" in the top-right corner of the video section, enter "http://localhost:2024" into the address and press Enter.
10. Bonus: put the peeper into OS startup apps. It passes the camera video through without re-encoding, so it barely uses any CPU, and only while the web page is open.

## Updating

Close the peeper, download the new release, replace the old folder with it and run `npm install` again, because the dependencies may have changed. Your settings are outside of that folder, so they stay.

Version 1.1.0 and older kept `settings.json` in the app's folder. If you update from one of these, copy the file into the new folder before the first start, and the app will take your settings from it.

# Compatibility

These are devices that were confirmed to work:

## Cameras

1. Tapo C110.

The camera has to send H.264 video, which is passed to the page as is.

## Temp sensors

1. Tapo T310
2. Tapo T315

## AMS

Bambu Lab AMS units show up in the sensor list by themselves, with the temperature and humidity from their built-in sensor. There is nothing to set up if:

1. The peeper runs on the computer where you use Orca Slicer or Bambu Studio with the printer. It takes the printer's LAN access code from the slicer's config.
2. The printer is on the same network, so the peeper can hear it announce its address on UDP port 2021. Allow Node.js through the firewall if asked.

The peeper only reads the printer's status, and LAN-only or developer mode isn't needed. The AMS measures at its main board, so it can read a bit warmer than a separate sensor.

Tested with a P1S and the first AMS. The humidity percentage needs a printer firmware that reports it, older ones only have a level from 1 to 5, which isn't shown.

## Slicer

1. Orca Slicer - works on Windows, in a Web Tabs tab on 2.5 or in the Device tab before that. The page plays the video with Media Source Extensions, which Linux builds of Orca only support when the system has an H.264 GStreamer decoder, such as `gstreamer1.0-libav` on Debian and Ubuntu. Not tested on Linux or macOS yet.
2. Bambu Studio - not compatible, there's no setting to set camera stream page URL.

# Contributions

These are very welcome, it's obvious I didn't pay much attention to how easy to use this is or whether it's compatible with many devices.

Run `npm test` for the tests and `npm run typecheck` to check types. Every change needs tests, see [CLAUDE.md](CLAUDE.md).

Versions and the changelog come from the commit titles, so write them as [Conventional Commits](https://www.conventionalcommits.org), such as `feat: show the AMS humidity` or `fix: reconnect to the camera`.

# Extras

1. [Awesome, clean mount for a C110 by HarryKlynn](https://makerworld.com/en/models/180019-p1p-p1s-tapo-c110-v2-internal-camera-mount)
2. [USB to 9v cable to power C110 from internal USB](https://www.aliexpress.com/item/1005005874548376.html?)
