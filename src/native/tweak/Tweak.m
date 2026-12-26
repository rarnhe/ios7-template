#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <objc/runtime.h>
#include <substrate.h>
#include <notify.h>
#include <spawn.h>
#include <signal.h>
#include <unistd.h>
#import "AppGeneratedConfig.h"
#import "AppIPC.h"
#import "AppRuntime.h"

extern char **environ;

static int gToggleToken = NOTIFY_TOKEN_INVALID;
static int gStateSyncToken = NOTIFY_TOKEN_INVALID;
static int gTweakActiveToken = NOTIFY_TOKEN_INVALID;
static int gToggleWatchToken = NOTIFY_TOKEN_INVALID;
static int gStateWatchToken = NOTIFY_TOKEN_INVALID;
static uint64_t gToggleGeneration = 0;
static CFAbsoluteTime gLastToggleAt = 0;

static UIImage *(*orig_SBApplicationIcon_generateIconImage)(id, SEL, int) = NULL;
static void (*orig_SBApplicationIcon_launchFromLocation)(id, SEL, int) = NULL;
static void (*orig_SBApplicationIcon_launchFromLocationContext)(id, SEL, int, id) = NULL;
static void (*orig_SBIconController_iconTapped)(id, SEL, id) = NULL;

@interface NSObject (AppShellSpringBoardPrivate)
+ (instancetype)sharedInstance;
- (id)model;
- (BOOL)isEditing;
- (id)icon;
- (void)setHighlighted:(BOOL)highlighted;
- (id)expectedIconForDisplayIdentifier:(NSString *)identifier;
- (id)applicationIconForDisplayIdentifier:(NSString *)identifier;
- (NSString *)applicationBundleID;
- (NSString *)leafIdentifier;
- (NSString *)displayIdentifier;
- (void)reloadIconImage;
- (void)reloadIconImagePurgingImageCache:(BOOL)purge;
- (void)applicationOpenURL:(NSURL *)url publicURLsOnly:(BOOL)publicOnly;
- (void)applicationOpenURL:(NSURL *)url;
@end

static BOOL ReadDiskState(void) {
    NSString *raw = [NSString stringWithContentsOfFile:@APP_STATE_FILE
                                              encoding:NSUTF8StringEncoding
                                                 error:nil];
    if (!raw) return NO;
    return [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] isEqualToString:@"1"];
}

static void WriteDiskState(uint64_t state) {
    [[NSFileManager defaultManager] createDirectoryAtPath:@APP_RUNTIME_DIR
                              withIntermediateDirectories:YES
                                               attributes:nil
                                                    error:nil];
    [(state != 0 ? @"1" : @"0") writeToFile:@APP_STATE_FILE
                                 atomically:YES
                                   encoding:NSUTF8StringEncoding
                                      error:nil];
}

static BOOL ReadToggleState(void) {
    uint64_t s = 0;
    if (gStateSyncToken != NOTIFY_TOKEN_INVALID && notify_get_state(gStateSyncToken, &s) == NOTIFY_STATUS_OK) {
        return s != 0;
    }
    if (gToggleToken != NOTIFY_TOKEN_INVALID && notify_get_state(gToggleToken, &s) == NOTIFY_STATUS_OK) {
        return s != 0;
    }
    return ReadDiskState();
}

static BOOL IsTargetIcon(id icon) {
    if (!icon) return NO;
    NSString *bid = nil;
    if ([icon respondsToSelector:@selector(applicationBundleID)]) {
        bid = [icon applicationBundleID];
    } else if ([icon respondsToSelector:@selector(leafIdentifier)]) {
        bid = [icon leafIdentifier];
    } else if ([icon respondsToSelector:@selector(displayIdentifier)]) {
        bid = [icon displayIdentifier];
    }
    return bid && [bid isEqualToString:@APP_BUNDLE_ID];
}

static void RefreshSpringBoardIcon(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        Class iconCtrlCls = NSClassFromString(@"SBIconController");
        id ctrl = iconCtrlCls ? [iconCtrlCls sharedInstance] : nil;
        id model = (ctrl && [ctrl respondsToSelector:@selector(model)]) ? [ctrl model] : nil;
        id icon = nil;
        if (model && [model respondsToSelector:@selector(expectedIconForDisplayIdentifier:)]) {
            icon = [model expectedIconForDisplayIdentifier:@APP_BUNDLE_ID];
        } else if (model && [model respondsToSelector:@selector(applicationIconForDisplayIdentifier:)]) {
            icon = [model applicationIconForDisplayIdentifier:@APP_BUNDLE_ID];
        }
        if (icon) {
            if ([icon respondsToSelector:@selector(reloadIconImagePurgingImageCache:)]) {
                [icon reloadIconImagePurgingImageCache:YES];
            } else if ([icon respondsToSelector:@selector(reloadIconImage)]) {
                [icon reloadIconImage];
            }
        }
    });
}

static void OpenLocalControlUrl(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSURL *url = [NSURL URLWithString:@APP_LOCALHOST_URL];
        id app = [UIApplication sharedApplication];
        if ([app respondsToSelector:@selector(applicationOpenURL:publicURLsOnly:)]) {
            [app applicationOpenURL:url publicURLsOnly:NO];
        } else if ([app respondsToSelector:@selector(applicationOpenURL:)]) {
            [app applicationOpenURL:url];
        } else {
            [app openURL:url];
        }
    });
}

static void EnsureDaemonSpawned(void) {
    if (AppProbeLoopbackPort(APP_DEFAULT_PORT, 60)) return;
    const char *candidates[2] = { APP_DAEMON_BIN_PATH, APP_FALLBACK_DAEMON_BIN_PATH };
    for (int i = 0; i < 2; i++) {
        if (access(candidates[i], X_OK) != 0) continue;
        pid_t pid = 0;
        char *argv[] = { (char *)candidates[i], NULL };
        if (posix_spawn(&pid, candidates[i], NULL, NULL, argv, environ) == 0) {
            return;
        }
    }
}

static void ToggleInPlace(void) {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    if (now - gLastToggleAt < 0.25) return;
    gLastToggleAt = now;

    uint64_t nextState = ReadToggleState() ? 0 : 1;
    uint64_t gen = ++gToggleGeneration;

    WriteDiskState(nextState);
    if (gToggleToken != NOTIFY_TOKEN_INVALID) notify_set_state(gToggleToken, nextState);
    if (gStateSyncToken != NOTIFY_TOKEN_INVALID) notify_set_state(gStateSyncToken, nextState);
    notify_post(nextState != 0 ? APP_NOTIFY_START : APP_NOTIFY_STOP);
    notify_post(APP_NOTIFY_TOGGLE);

    AudioServicesPlaySystemSound(nextState != 0 ? 1104 : 1105);
    RefreshSpringBoardIcon();
    AppAppendLog(@APP_LOG_FILE, @"Tweak", nextState ? @"Toggled ON" : @"Toggled OFF");

    if (nextState != 0) {
        dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
            EnsureDaemonSpawned();
            for (int i = 0; i < 12; i++) {
                if (gToggleGeneration != gen) return;
                if (AppProbeLoopbackPort(APP_DEFAULT_PORT, 60)) break;
                usleep(50000);
            }
            if (gToggleGeneration == gen && ReadToggleState()) {
                OpenLocalControlUrl();
            }
        });
    }
}

static UIImage *hook_SBApplicationIcon_generateIconImage(id self, SEL _cmd, int format) {
    if (IsTargetIcon(self) && ReadToggleState()) {
        CGFloat scale = [UIScreen mainScreen].scale;
        NSString *name = (scale >= 2.0) ? @"Icon-On-76@2x.png" : @"Icon-On-76.png";
        NSString *imgPath = [@APP_BUNDLE_PATH stringByAppendingPathComponent:name];
        UIImage *onImg = [UIImage imageWithContentsOfFile:imgPath];
        if (onImg) return onImg;
    }
    return orig_SBApplicationIcon_generateIconImage(self, _cmd, format);
}

static void hook_SBApplicationIcon_launchFromLocation(id self, SEL _cmd, int location) {
    if (IsTargetIcon(self)) {
        ToggleInPlace();
        return;
    }
    orig_SBApplicationIcon_launchFromLocation(self, _cmd, location);
}

static void hook_SBApplicationIcon_launchFromLocationContext(id self, SEL _cmd, int location, id context) {
    if (IsTargetIcon(self)) {
        ToggleInPlace();
        return;
    }
    orig_SBApplicationIcon_launchFromLocationContext(self, _cmd, location, context);
}

static void hook_SBIconController_iconTapped(id self, SEL _cmd, id iconView) {
    BOOL editing = [self respondsToSelector:@selector(isEditing)] ? [self isEditing] : NO;
    id icon = (iconView && [iconView respondsToSelector:@selector(icon)]) ? [iconView icon] : nil;
    if (!editing && IsTargetIcon(icon)) {
        if ([iconView respondsToSelector:@selector(setHighlighted:)]) {
            [iconView setHighlighted:NO];
        }
        ToggleInPlace();
        return;
    }
    orig_SBIconController_iconTapped(self, _cmd, iconView);
}

__attribute__((constructor))
static void AppShellTweakInit(void) {
    @autoreleasepool {
        notify_register_check(APP_NOTIFY_TOGGLE, &gToggleToken);
        notify_register_check(APP_NOTIFY_STATE, &gStateSyncToken);
        if (notify_register_check(APP_NOTIFY_TWEAK, &gTweakActiveToken) == NOTIFY_STATUS_OK) {
            notify_set_state(gTweakActiveToken, 1);
            notify_post(APP_NOTIFY_TWEAK);
        }

        uint64_t initial = ReadDiskState() ? 1 : 0;
        if (gToggleToken != NOTIFY_TOKEN_INVALID) notify_set_state(gToggleToken, initial);
        if (gStateSyncToken != NOTIFY_TOKEN_INVALID) notify_set_state(gStateSyncToken, initial);

        notify_register_dispatch(APP_NOTIFY_STATE, &gStateWatchToken, dispatch_get_main_queue(), ^(int token) {
            (void)token;
            RefreshSpringBoardIcon();
        });
        notify_register_dispatch(APP_NOTIFY_TOGGLE, &gToggleWatchToken, dispatch_get_main_queue(), ^(int token) {
            (void)token;
            RefreshSpringBoardIcon();
        });

        Class appIconCls = NSClassFromString(@"SBApplicationIcon");
        if (appIconCls) {
            MSHookMessageEx(appIconCls, @selector(generateIconImage:),
                            (IMP)hook_SBApplicationIcon_generateIconImage,
                            (IMP *)&orig_SBApplicationIcon_generateIconImage);
            MSHookMessageEx(appIconCls, @selector(launchFromLocation:),
                            (IMP)hook_SBApplicationIcon_launchFromLocation,
                            (IMP *)&orig_SBApplicationIcon_launchFromLocation);
            MSHookMessageEx(appIconCls, @selector(launchFromLocation:context:),
                            (IMP)hook_SBApplicationIcon_launchFromLocationContext,
                            (IMP *)&orig_SBApplicationIcon_launchFromLocationContext);
        }

        Class iconCtrlCls = NSClassFromString(@"SBIconController");
        if (iconCtrlCls) {
            MSHookMessageEx(iconCtrlCls, @selector(iconTapped:),
                            (IMP)hook_SBIconController_iconTapped,
                            (IMP *)&orig_SBIconController_iconTapped);
        }
    }
}
