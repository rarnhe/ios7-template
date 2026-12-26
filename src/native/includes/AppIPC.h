#ifndef APP_IPC_H
#define APP_IPC_H

#import <Foundation/Foundation.h>
#include <notify.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/select.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

static const off_t kAppMaxLogBytes = 2 * 1024 * 1024;

static inline void AppAppendLog(NSString *logPath, NSString *tag, NSString *msg) {
    if (!logPath || !msg) return;
    const char *cpath = [logPath UTF8String];
    if (!cpath) return;

    struct stat st;
    if (stat(cpath, &st) == 0 && st.st_size > kAppMaxLogBytes) {
        NSString *backup = [logPath stringByAppendingString:@".1"];
        rename(cpath, [backup UTF8String]);
    }

    FILE *fp = fopen(cpath, "a");
    if (!fp) return;
    time_t now = time(NULL);
    struct tm tmBuf;
    localtime_r(&now, &tmBuf);
    char ts[32];
    strftime(ts, sizeof(ts), "%Y-%m-%d %H:%M:%S", &tmBuf);
    fprintf(fp, "%s [%s] %s\n", ts, [tag UTF8String] ?: "App", [msg UTF8String] ?: "");
    fclose(fp);
}

static inline BOOL AppNotifyReadState(const char *name, uint64_t *outState) {
    if (!name || !outState) return NO;
    int tok = NOTIFY_TOKEN_INVALID;
    if (notify_register_check(name, &tok) != NOTIFY_STATUS_OK) {
        return NO;
    }
    uint64_t val = 0;
    uint32_t st = notify_get_state(tok, &val);
    notify_cancel(tok);
    if (st != NOTIFY_STATUS_OK) return NO;
    *outState = val;
    return YES;
}

static inline BOOL AppNotifyWriteAndPost(const char *name, uint64_t state) {
    if (!name) return NO;
    int tok = NOTIFY_TOKEN_INVALID;
    if (notify_register_check(name, &tok) == NOTIFY_STATUS_OK) {
        notify_set_state(tok, state);
        notify_cancel(tok);
    }
    return notify_post(name) == NOTIFY_STATUS_OK;
}

static inline BOOL AppWriteAtomicPlist(NSString *path, NSDictionary *payload) {
    if (!path || !payload) return NO;
    NSString *dir = [path stringByDeletingLastPathComponent];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir
                              withIntermediateDirectories:YES
                                               attributes:nil
                                                    error:nil];
    NSError *err = nil;
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:payload
                                                              format:NSPropertyListBinaryFormat_v1_0
                                                             options:0
                                                               error:&err];
    if (!data || err) return NO;
    return [data writeToFile:path atomically:YES];
}

static inline NSDictionary *AppReadAtomicPlist(NSString *path) {
    if (!path) return nil;
    NSData *data = [NSData dataWithContentsOfFile:path];
    if (!data) return nil;
    id obj = [NSPropertyListSerialization propertyListWithData:data
                                                       options:NSPropertyListImmutable
                                                        format:NULL
                                                         error:NULL];
    return [obj isKindOfClass:[NSDictionary class]] ? (NSDictionary *)obj : nil;
}

static inline BOOL AppProbeLoopbackPort(uint16_t port, int timeoutMs) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return NO;

    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    int rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
    BOOL ok = NO;
    if (rc == 0) {
        ok = YES;
    } else if (rc < 0 && errno == EINPROGRESS) {
        fd_set wfds;
        FD_ZERO(&wfds);
        FD_SET(fd, &wfds);
        struct timeval tv;
        tv.tv_sec = timeoutMs / 1000;
        tv.tv_usec = (timeoutMs % 1000) * 1000;
        if (select(fd + 1, NULL, &wfds, NULL, &tv) > 0) {
            int soErr = 0;
            socklen_t len = sizeof(soErr);
            if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &len) == 0 && soErr == 0) {
                ok = YES;
            }
        }
    }

    close(fd);
    return ok;
}

#endif
