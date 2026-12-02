#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>
#include <unistd.h>
#include <dlfcn.h>
#include <pthread.h>
#include <sys/time.h>

// Bridge between Hammerspoon (mute.lua) and Jabra's official libjabra.dylib SDK.
// Supports both GN_HID (0xFF00) and STD_HID (0x0B/0x08) automatically.
// - Emits "CONNECTED <name>" / "DISCONNECTED <id>" on device attach/detach.
// - Emits "MUTE_PRESSED" when the Jabra puck's physical mute button is pressed.
// - Reads "MUTE 1" / "MUTE 0" / "QUIT" from stdin to drive the puck's Mute LED.

#define MAX_DEVICES 16
#define JABRA_HID_MUTE 2
#define LIBJABRA_PATH "/Applications/Jabra Direct.app/Contents/Resources/app.asar.unpacked/node_modules/@gnaudio/jabra-node-sdk/Release/libjabra.dylib"

typedef struct {
    unsigned short deviceID;
    unsigned short productID;
    unsigned short vendorID;
    char* deviceName;
    char* usbDevicePath;
    char* parentInstanceId;
    int errStatus;
    bool isBTPaired;
    char* dongleName;
    char* variant;
    char* ESN;
    bool isInFirmwareUpdateMode;
    int deviceconnection;
    unsigned long parentDeviceId;
} Jabra_DeviceInfo;

static void (*fn_SetAppID)(const char*) = NULL;
static bool (*fn_InitializeV2)(void*, void*, void*, void*, void*, bool, void*) = NULL;
static void (*fn_Uninitialize)(void) = NULL;
static bool (*fn_IsMuteSupported)(unsigned short) = NULL;
static int  (*fn_SetMute)(unsigned short, bool) = NULL;
static void (*fn_SetStdHidEvents)(bool) = NULL;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static unsigned short attachedIds[MAX_DEVICES];
static int attachedCount = 0;
static double lastSetMuteMs = 0;

static double nowMs(void) {
    struct timeval tv;
    gettimeofday(&tv, NULL);
    return (double)tv.tv_sec * 1000.0 + (double)tv.tv_usec / 1000.0;
}

static void emit(const char* msg) {
    printf("%s\n", msg);
    fflush(stdout);
}

static void onDeviceAttached(Jabra_DeviceInfo info) {
    if (fn_IsMuteSupported && !fn_IsMuteSupported(info.deviceID)) {
        return;
    }
    pthread_mutex_lock(&lock);
    bool exists = false;
    for (int i = 0; i < attachedCount; i++) {
        if (attachedIds[i] == info.deviceID) { exists = true; break; }
    }
    if (!exists && attachedCount < MAX_DEVICES) {
        attachedIds[attachedCount++] = info.deviceID;
    }
    pthread_mutex_unlock(&lock);

    char buf[256];
    snprintf(buf, sizeof(buf), "CONNECTED %s", info.deviceName ? info.deviceName : "Jabra Device");
    emit(buf);
}

static void onDeviceRemoved(unsigned short deviceID) {
    bool removed = false;
    pthread_mutex_lock(&lock);
    for (int i = 0; i < attachedCount; i++) {
        if (attachedIds[i] == deviceID) {
            attachedIds[i] = attachedIds[--attachedCount];
            removed = true;
            break;
        }
    }
    pthread_mutex_unlock(&lock);

    if (removed) {
        char buf[64];
        snprintf(buf, sizeof(buf), "DISCONNECTED %u", deviceID);
        emit(buf);
    }
}

static void logEvent(const char* kind, unsigned int a, unsigned int b, int c) {
    FILE* f = fopen("/tmp/jabra_bridge.log", "a");
    if (f) {
        fprintf(f, "%s a=%u b=%u c=%d\n", kind, a, b, c);
        fclose(f);
    }
}

static void onButtonRawHid(unsigned short deviceID, unsigned short usagePage, unsigned short usage, bool buttonInData) {
    (void)deviceID;
    logEvent("RAW", usagePage, usage, buttonInData ? 1 : 0);
}

static void onButtonTranslated(unsigned short deviceID, int translatedInData, bool buttonInData) {
    (void)deviceID;
    logEvent("TRANS", deviceID, (unsigned int)translatedInData, buttonInData ? 1 : 0);
    if (translatedInData == JABRA_HID_MUTE) {
        double t = nowMs();
        pthread_mutex_lock(&lock);
        bool ignore = (t - lastSetMuteMs < 300.0);
        pthread_mutex_unlock(&lock);
        if (!ignore) {
            emit(buttonInData ? "JABRA_MUTE 1" : "JABRA_MUTE 0");
        }
    }
}

static void setAllMute(bool muted) {
    if (!fn_SetMute) return;
    unsigned short ids[MAX_DEVICES];
    int count = 0;

    pthread_mutex_lock(&lock);
    lastSetMuteMs = nowMs();
    count = attachedCount;
    for (int i = 0; i < count; i++) ids[i] = attachedIds[i];
    pthread_mutex_unlock(&lock);

    for (int i = 0; i < count; i++) {
        int rc = fn_SetMute(ids[i], muted);
        logEvent("SETMUTE", ids[i], muted ? 1 : 0, rc);
    }
}

int main(void) {
    void* h = dlopen(LIBJABRA_PATH, RTLD_NOW);
    if (!h) {
        fprintf(stderr, "jabra_bridge: dlopen failed: %s\n", dlerror());
        return 0;
    }

    fn_SetAppID = dlsym(h, "Jabra_SetAppID");
    fn_InitializeV2 = dlsym(h, "Jabra_InitializeV2");
    fn_Uninitialize = dlsym(h, "Jabra_Uninitialize");
    fn_IsMuteSupported = dlsym(h, "Jabra_IsMuteSupported");
    fn_SetMute = dlsym(h, "Jabra_SetMute");
    fn_SetStdHidEvents = dlsym(h, "Jabra_SetStdHidEventsFromJabraDevices");

    if (!fn_SetAppID || !fn_InitializeV2 || !fn_Uninitialize || !fn_SetMute) {
        fprintf(stderr, "jabra_bridge: missing required symbols in libjabra\n");
        return 0;
    }

    fn_SetAppID("GeekSpoons-MuteBridge");
    if (!fn_InitializeV2(NULL, onDeviceAttached, onDeviceRemoved, onButtonRawHid, onButtonTranslated, false, NULL)) {
        fprintf(stderr, "jabra_bridge: Jabra_InitializeV2 failed\n");
        return 1;
    }
    if (fn_SetStdHidEvents) {
        fn_SetStdHidEvents(true);
    }

    char line[128];
    while (fgets(line, sizeof(line), stdin) != NULL) {
        size_t len = strlen(line);
        while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) {
            line[--len] = '\0';
        }
        if (strcmp(line, "MUTE 1") == 0) {
            logEvent("STDIN", 1, 0, 0);
            setAllMute(true);
        } else if (strcmp(line, "MUTE 0") == 0) {
            logEvent("STDIN", 0, 0, 0);
            setAllMute(false);
        } else if (strcmp(line, "QUIT") == 0) {
            break;
        }
    }

    fn_Uninitialize();
    return 0;
}
