#import <UIKit/UIKit.h>
#import <AudioToolbox/AudioToolbox.h>
#include <spawn.h>
#include <signal.h>
#include <unistd.h>
#import "AppGeneratedConfig.h"
#import "AppIPC.h"
#import "AppRuntime.h"

extern char **environ;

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

static BOOL IsDaemonAlive(void) {
    NSString *raw = [NSString stringWithContentsOfFile:@APP_PID_FILE
                                              encoding:NSUTF8StringEncoding
                                                 error:nil];
    int pid = raw ? [raw intValue] : 0;
    return (pid > 1) && (kill((pid_t)pid, 0) == 0 || errno == EPERM);
}

static void EnsureDaemonRunning(void) {
    if (AppProbeLoopbackPort(APP_DEFAULT_PORT, 80) || IsDaemonAlive()) {
        return;
    }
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

@interface AppShellDelegate : UIResponder <UIApplicationDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@implementation AppShellDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    uint64_t currentState = ReadDiskState() ? 1 : 0;
    uint64_t notifyState = 0;
    if (AppNotifyReadState(APP_NOTIFY_TOGGLE, &notifyState) && notifyState != 0) {
        currentState = 1;
    }

    uint64_t nextState = (currentState == 0) ? 1 : 0;
    WriteDiskState(nextState);
    AppNotifyWriteAndPost(APP_NOTIFY_TOGGLE, nextState);
    notify_post(nextState != 0 ? APP_NOTIFY_START : APP_NOTIFY_STOP);

    application.applicationIconBadgeNumber = 0;
    AudioServicesPlaySystemSound(nextState != 0 ? 1104 : 1105);

    if (nextState != 0) {
        dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
            EnsureDaemonRunning();
            for (int i = 0; i < 10; i++) {
                if (AppProbeLoopbackPort(APP_DEFAULT_PORT, 60)) break;
                usleep(50000);
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                [application openURL:[NSURL URLWithString:@APP_LOCALHOST_URL]];
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.25 * NSEC_PER_SEC)),
                               dispatch_get_main_queue(), ^{
                    exit(0);
                });
            });
        });
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            AppInvokeVoid0(application, @"suspend");
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.1 * NSEC_PER_SEC)),
                           dispatch_get_main_queue(), ^{
                exit(0);
            });
        });
    }

    return YES;
}

@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([AppShellDelegate class]));
    }
}
