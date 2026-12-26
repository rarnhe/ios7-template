#import <Foundation/Foundation.h>
#import <JavaScriptCore/JavaScriptCore.h>
#include <notify.h>
#include <ifaddrs.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
#include <string.h>
#include <stdlib.h>
#import "AppGeneratedConfig.h"
#import "AppIPC.h"
#import "AppRuntime.h"

// Zero-UIKit LaunchDaemon:
// 1. All JSContext evaluations, timers, and HTTP callbacks execute on ONE serial GCD queue.
// 2. Large HTTP request payloads stream directly to a temp file in C/ObjC; JS only receives bodyFilePath.
// 3. Supports live hot-reload of APP_MAIN_JS_FILE via APP_NOTIFY_RELOAD without restarting the daemon.

static NSString *GetLanIPv4Address(void) {
    struct ifaddrs *interfaces = NULL;
    NSString *best = @"127.0.0.1";
    if (getifaddrs(&interfaces) == 0) {
        for (struct ifaddrs *addr = interfaces; addr != NULL; addr = addr->ifa_next) {
            if (!addr->ifa_addr || addr->ifa_addr->sa_family != AF_INET) continue;
            NSString *name = [NSString stringWithUTF8String:addr->ifa_name];
            if (![name hasPrefix:@"en"]) continue;
            char buf[INET_ADDRSTRLEN];
            struct sockaddr_in *sin = (struct sockaddr_in *)addr->ifa_addr;
            if (inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) {
                NSString *ip = [NSString stringWithUTF8String:buf];
                if (![ip hasPrefix:@"169.254."] && ![ip isEqualToString:@"127.0.0.1"]) {
                    best = ip;
                    break;
                }
            }
        }
        freeifaddrs(interfaces);
    }
    return best;
}

static BOOL OpenUrlViaSpringBoardServices(NSString *urlString) {
    if (!urlString.length) return NO;
    typedef int (*SBSOpenFn)(CFURLRef, Boolean);
    SBSOpenFn openFn = (SBSOpenFn)AppResolveSymbol(
        "/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices",
        "SBSLaunchApplicationWithIdentifierAndURLAndLaunchOptions"
    );
    (void)openFn;
    typedef int (*SBSOpenSensitiveFn)(CFURLRef, Boolean);
    SBSOpenSensitiveFn sensitive = (SBSOpenSensitiveFn)AppResolveSymbol(
        "/System/Library/PrivateFrameworks/SpringBoardServices.framework/SpringBoardServices",
        "SBSOpenSensitiveURLAndUnlock"
    );
    if (!sensitive) return NO;
    NSURL *url = [NSURL URLWithString:urlString];
    if (!url) return NO;
    return sensitive((__bridge CFURLRef)url, true) == 0;
}

static NSString *HttpReasonPhrase(int status) {
    switch (status) {
        case 200: return @"OK";
        case 201: return @"Created";
        case 204: return @"No Content";
        case 400: return @"Bad Request";
        case 403: return @"Forbidden";
        case 404: return @"Not Found";
        case 405: return @"Method Not Allowed";
        default: return @"Internal Server Error";
    }
}

static void WriteAllBytes(int fd, const uint8_t *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, buf + sent, len - sent, 0);
        if (n > 0) {
            sent += (size_t)n;
        } else if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) {
            usleep(1000);
        } else {
            break;
        }
    }
}

@interface AppHttpConnection : NSObject
@property (nonatomic, assign) int fd;
@property (nonatomic, strong) dispatch_source_t readSource;
@property (nonatomic, strong) NSMutableData *headerBuf;
@property (nonatomic, assign) BOOL headersParsed;
@property (nonatomic, copy) NSString *method;
@property (nonatomic, copy) NSString *url;
@property (nonatomic, copy) NSString *path;
@property (nonatomic, copy) NSString *query;
@property (nonatomic, copy) NSString *remoteAddress;
@property (nonatomic, strong) NSMutableDictionary *headers;
@property (nonatomic, assign) long long contentLength;
@property (nonatomic, assign) long long bodyReceived;
@property (nonatomic, copy) NSString *uploadTempPath;
@property (nonatomic, assign) int uploadFd;
@end

@implementation AppHttpConnection
- (instancetype)init {
    self = [super init];
    if (self) {
        _fd = -1;
        _uploadFd = -1;
        _headerBuf = [NSMutableData data];
        _headers = [NSMutableDictionary dictionary];
    }
    return self;
}
- (void)cleanupTempFile {
    if (_uploadFd >= 0) {
        close(_uploadFd);
        _uploadFd = -1;
    }
    if (_uploadTempPath.length > 0) {
        unlink([_uploadTempPath UTF8String]);
        _uploadTempPath = nil;
    }
}
@end

@interface AppDaemon : NSObject
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, strong) JSContext *context;
@property (nonatomic, strong) JSManagedValue *httpHandler;
@property (nonatomic, strong) NSMutableDictionary *timers;
@property (nonatomic, assign) NSUInteger timerSeq;
@property (nonatomic, assign) int listenFd;
@property (nonatomic, strong) dispatch_source_t acceptSource;
@property (nonatomic, strong) NSMutableSet *activeConnections;
@property (nonatomic, assign) BOOL running;
@property (nonatomic, assign) BOOL lastWasUserToggle;
@property (nonatomic, assign) uint64_t uploadSeq;
@end

@implementation AppDaemon

- (instancetype)initWithQueue:(dispatch_queue_t)queue {
    self = [super init];
    if (self) {
        _queue = queue;
        _timers = [NSMutableDictionary dictionary];
        _activeConnections = [NSMutableSet set];
        _listenFd = -1;
    }
    return self;
}

- (void)logMessage:(NSString *)msg {
    AppAppendLog(@APP_LOG_FILE, @APP_DAEMON_NAME, msg);
}

- (void)syncPublicState:(BOOL)isRunning {
    AppNotifyWriteAndPost(APP_NOTIFY_STATE, isRunning ? 1 : 0);
}

#pragma mark - POSIX Non-Blocking Streaming HTTP Server

- (int)startHttpServerOnPort:(int)port handler:(JSValue *)handlerVal {
    [self stopHttpServer];
    if (!handlerVal || [handlerVal isUndefined] || [handlerVal isNull]) {
        return -1;
    }
    self.httpHandler = [JSManagedValue managedValueWithValue:handlerVal];
    [self.context.virtualMachine addManagedReference:self.httpHandler withOwner:self];

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) {
        [self logMessage:[NSString stringWithFormat:@"socket() failed: %s", strerror(errno)]];
        return -1;
    }

    int opt = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    addr.sin_addr.s_addr = htonl(INADDR_ANY);

    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        [self logMessage:[NSString stringWithFormat:@"bind(%d) failed: %s", port, strerror(errno)]];
        close(fd);
        return -1;
    }

    if (listen(fd, 32) < 0) {
        [self logMessage:[NSString stringWithFormat:@"listen() failed: %s", strerror(errno)]];
        close(fd);
        return -1;
    }

    socklen_t addrLen = sizeof(addr);
    int boundPort = port;
    if (getsockname(fd, (struct sockaddr *)&addr, &addrLen) == 0) {
        boundPort = ntohs(addr.sin_port);
    }

    self.listenFd = fd;
    __weak typeof(self) weakSelf = self;
    dispatch_source_t src = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)fd, 0, self.queue);
    dispatch_source_set_event_handler(src, ^{
        [weakSelf acceptPendingConnections];
    });
    dispatch_source_set_cancel_handler(src, ^{
        close(fd);
    });
    self.acceptSource = src;
    dispatch_resume(src);
    return boundPort;
}

- (void)stopHttpServer {
    if (self.acceptSource) {
        dispatch_source_cancel(self.acceptSource);
        self.acceptSource = nil;
    }
    self.listenFd = -1;
    for (AppHttpConnection *conn in [self.activeConnections copy]) {
        [self closeConnection:conn];
    }
    if (self.httpHandler && self.context) {
        [self.context.virtualMachine removeManagedReference:self.httpHandler withOwner:self];
    }
    self.httpHandler = nil;
}

- (void)acceptPendingConnections {
    while (self.listenFd >= 0) {
        struct sockaddr_in peer;
        socklen_t peerLen = sizeof(peer);
        int cfd = accept(self.listenFd, (struct sockaddr *)&peer, &peerLen);
        if (cfd < 0) break;

        int one = 1;
        setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
        int flags = fcntl(cfd, F_GETFL, 0);
        if (flags >= 0) fcntl(cfd, F_SETFL, flags | O_NONBLOCK);

        char ipBuf[INET_ADDRSTRLEN] = "127.0.0.1";
        inet_ntop(AF_INET, &peer.sin_addr, ipBuf, sizeof(ipBuf));

        AppHttpConnection *conn = [[AppHttpConnection alloc] init];
        conn.fd = cfd;
        conn.remoteAddress = [NSString stringWithUTF8String:ipBuf];
        [self.activeConnections addObject:conn];

        __weak typeof(self) weakSelf = self;
        dispatch_source_t rs = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)cfd, 0, self.queue);
        dispatch_source_set_event_handler(rs, ^{
            [weakSelf handleReadableConnection:conn];
        });
        dispatch_source_set_cancel_handler(rs, ^{
            if (conn.fd >= 0) {
                close(conn.fd);
                conn.fd = -1;
            }
            [conn cleanupTempFile];
        });
        conn.readSource = rs;
        dispatch_resume(rs);
    }
}

- (void)closeConnection:(AppHttpConnection *)conn {
    if (!conn) return;
    [self.activeConnections removeObject:conn];
    if (conn.readSource) {
        dispatch_source_cancel(conn.readSource);
        conn.readSource = nil;
    } else if (conn.fd >= 0) {
        close(conn.fd);
        conn.fd = -1;
        [conn cleanupTempFile];
    }
}

- (void)handleReadableConnection:(AppHttpConnection *)conn {
    uint8_t buf[32768];
    while (YES) {
        ssize_t n = recv(conn.fd, buf, sizeof(buf), 0);
        if (n < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK) return;
            [self closeConnection:conn];
            return;
        }
        if (n == 0) {
            if (conn.headersParsed && conn.bodyReceived >= conn.contentLength) {
                [self finishAndRespond:conn];
            } else {
                [self closeConnection:conn];
            }
            return;
        }

        if (!conn.headersParsed) {
            [conn.headerBuf appendBytes:buf length:(NSUInteger)n];
            NSData *delim = [@"\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding];
            NSRange found = [conn.headerBuf rangeOfData:delim options:0 range:NSMakeRange(0, conn.headerBuf.length)];
            if (found.location == NSNotFound) {
                if (conn.headerBuf.length > 65536) {
                    [self closeConnection:conn];
                }
                continue;
            }

            NSData *headData = [conn.headerBuf subdataWithRange:NSMakeRange(0, found.location)];
            NSString *headStr = [[NSString alloc] initWithData:headData encoding:NSUTF8StringEncoding] ?: @"";
            NSArray *lines = [headStr componentsSeparatedByString:@"\r\n"];
            if (lines.count == 0) {
                [self closeConnection:conn];
                return;
            }
            NSArray *reqLine = [lines[0] componentsSeparatedByString:@" "];
            conn.method = reqLine.count > 0 ? reqLine[0] : @"GET";
            conn.url = reqLine.count > 1 ? reqLine[1] : @"/";
            NSRange qRange = [conn.url rangeOfString:@"?"];
            if (qRange.location != NSNotFound) {
                conn.path = [conn.url substringToIndex:qRange.location];
                conn.query = [conn.url substringFromIndex:qRange.location + 1];
            } else {
                conn.path = conn.url;
                conn.query = @"";
            }

            for (NSUInteger i = 1; i < lines.count; i++) {
                NSRange colon = [lines[i] rangeOfString:@":"];
                if (colon.location == NSNotFound) continue;
                NSString *k = [[[lines[i] substringToIndex:colon.location] lowercaseString]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
                NSString *v = [[lines[i] substringFromIndex:colon.location + 1]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
                conn.headers[k] = v;
            }

            conn.contentLength = [conn.headers[@"content-length"] longLongValue];
            conn.headersParsed = YES;

            NSUInteger bodyStart = found.location + found.length;
            NSUInteger extraLen = conn.headerBuf.length - bodyStart;

            if (conn.contentLength > 0) {
                [[NSFileManager defaultManager] createDirectoryAtPath:@APP_TMP_DIR
                                          withIntermediateDirectories:YES
                                                           attributes:nil
                                                                error:nil];
                conn.uploadTempPath = [NSString stringWithFormat:@"%@/req-%llu.tmp",
                                       @APP_TMP_DIR, (unsigned long long)(++self.uploadSeq)];
                conn.uploadFd = open([conn.uploadTempPath UTF8String], O_CREAT | O_WRONLY | O_TRUNC, 0644);
                if (conn.uploadFd < 0) {
                    [self closeConnection:conn];
                    return;
                }
                if (extraLen > 0) {
                    const uint8_t *extraBytes = (const uint8_t *)conn.headerBuf.bytes + bodyStart;
                    ssize_t w = write(conn.uploadFd, extraBytes, extraLen);
                    if (w > 0) conn.bodyReceived += w;
                }
            }
            conn.headerBuf = nil;
        } else if (conn.uploadFd >= 0) {
            ssize_t w = write(conn.uploadFd, buf, (size_t)n);
            if (w > 0) conn.bodyReceived += w;
        }

        if (conn.headersParsed && conn.bodyReceived >= conn.contentLength) {
            [self finishAndRespond:conn];
            return;
        }
    }
}

- (void)finishAndRespond:(AppHttpConnection *)conn {
    if (conn.uploadFd >= 0) {
        close(conn.uploadFd);
        conn.uploadFd = -1;
    }

    JSValue *fn = self.httpHandler ? self.httpHandler.value : nil;
    if (!fn || [fn isUndefined]) {
        [self closeConnection:conn];
        return;
    }

    NSDictionary *reqObj = @{
        @"method": conn.method ?: @"GET",
        @"url": conn.url ?: @"/",
        @"path": conn.path ?: @"/",
        @"query": conn.query ?: @"",
        @"headers": conn.headers ?: @{},
        @"bodyText": @"",
        @"bodyFilePath": conn.uploadTempPath ?: @"",
        @"remoteAddress": conn.remoteAddress ?: @"127.0.0.1"
    };

    JSValue *resVal = [fn callWithArguments:@[reqObj]];
    NSDictionary *resDict = [resVal toDictionary];
    int status = [resDict[@"status"] intValue] ?: 200;
    NSDictionary *headers = [resDict[@"headers"] isKindOfClass:[NSDictionary class]] ? resDict[@"headers"] : @{};
    NSString *filePath = [resDict[@"filePath"] isKindOfClass:[NSString class]] ? resDict[@"filePath"] : nil;
    NSString *bodyBase64 = [resDict[@"bodyBase64"] isKindOfClass:[NSString class]] ? resDict[@"bodyBase64"] : nil;
    NSString *bodyText = [resDict[@"bodyText"] isKindOfClass:[NSString class]] ? resDict[@"bodyText"] : @"";

    NSData *bodyData = nil;
    long long contentLen = 0;
    int streamFd = -1;

    if (filePath.length > 0) {
        struct stat st;
        if (stat([filePath UTF8String], &st) == 0 && S_ISREG(st.st_mode)) {
            streamFd = open([filePath UTF8String], O_RDONLY);
            contentLen = st.st_size;
        }
    }
    if (streamFd < 0) {
        if (bodyBase64.length > 0) {
            bodyData = [[NSData alloc] initWithBase64EncodedString:bodyBase64 options:0];
        } else {
            bodyData = [bodyText dataUsingEncoding:NSUTF8StringEncoding];
        }
        contentLen = (long long)bodyData.length;
    }

    NSMutableString *head = [NSMutableString stringWithFormat:@"HTTP/1.1 %d %@\r\n", status, HttpReasonPhrase(status)];
    for (NSString *k in headers) {
        [head appendFormat:@"%@: %@\r\n", k, headers[k]];
    }
    [head appendFormat:@"Content-Length: %lld\r\nConnection: close\r\n\r\n", contentLen];
    NSData *headBytes = [head dataUsingEncoding:NSUTF8StringEncoding];
    WriteAllBytes(conn.fd, (const uint8_t *)headBytes.bytes, headBytes.length);

    if (streamFd >= 0) {
        uint8_t chunk[32768];
        ssize_t r;
        while ((r = read(streamFd, chunk, sizeof(chunk))) > 0) {
            WriteAllBytes(conn.fd, chunk, (size_t)r);
        }
        close(streamFd);
    } else if (bodyData.length > 0) {
        WriteAllBytes(conn.fd, (const uint8_t *)bodyData.bytes, bodyData.length);
    }

    [self closeConnection:conn];
}

#pragma mark - JSContext Lifecycle & Canonical Bridge

- (void)installBridgeOnContext:(JSContext *)ctx {
    __weak typeof(self) weakSelf = self;

    ctx.exceptionHandler = ^(JSContext *context, JSValue *exception) {
        (void)context;
        [weakSelf logMessage:[NSString stringWithFormat:@"JS exception: %@", exception]];
    };

    ctx[@"__ios7Log"] = ^(JSValue *msg) {
        [weakSelf logMessage:[msg toString]];
    };

    ctx[@"__ios7GetLanIp"] = ^NSString * {
        return GetLanIPv4Address();
    };

    ctx[@"__ios7IsUserToggle"] = ^BOOL {
        return weakSelf.lastWasUserToggle;
    };

    ctx[@"__ios7OpenUrl"] = ^BOOL(JSValue *urlVal) {
        return OpenUrlViaSpringBoardServices([urlVal toString]);
    };

    ctx[@"__ios7SetTimeout"] = ^double(JSValue *fnVal, JSValue *msVal) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || !fnVal || [fnVal isUndefined]) return 0;
        NSUInteger tid = ++strongSelf.timerSeq;
        double ms = [msVal toDouble];
        if (ms < 0) ms = 0;

        JSManagedValue *managedFn = [JSManagedValue managedValueWithValue:fnVal];
        [strongSelf.context.virtualMachine addManagedReference:managedFn withOwner:strongSelf];

        dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, strongSelf.queue);
        dispatch_source_set_timer(timer,
                                  dispatch_time(DISPATCH_TIME_NOW, (int64_t)(ms * NSEC_PER_MSEC)),
                                  DISPATCH_TIME_FOREVER,
                                  10 * NSEC_PER_MSEC);
        dispatch_source_set_event_handler(timer, ^{
            dispatch_source_cancel(timer);
            [strongSelf.timers removeObjectForKey:@(tid)];
            JSValue *cb = managedFn.value;
            if (cb && ![cb isUndefined]) {
                [cb callWithArguments:@[]];
            }
            if (strongSelf.context) {
                [strongSelf.context.virtualMachine removeManagedReference:managedFn withOwner:strongSelf];
            }
        });
        strongSelf.timers[@(tid)] = timer;
        dispatch_resume(timer);
        return (double)tid;
    };

    ctx[@"__ios7ClearTimeout"] = ^(JSValue *idVal) {
        NSNumber *key = @((NSUInteger)[idVal toUInt32]);
        dispatch_source_t timer = weakSelf.timers[key];
        if (timer) {
            dispatch_source_cancel(timer);
            [weakSelf.timers removeObjectForKey:key];
        }
    };

    ctx[@"__ios7GetBaseDir"] = ^NSString * {
        return @APP_DATA_DIR;
    };

    ctx[@"__ios7StatFile"] = ^NSDictionary *(JSValue *pathVal) {
        NSString *p = [pathVal toString];
        struct stat st;
        if (!p.length || stat([p UTF8String], &st) != 0) {
            return @{ @"exists": @NO, @"isDirectory": @NO, @"isFile": @NO, @"size": @0, @"mtimeMs": @0 };
        }
        return @{
            @"exists": @YES,
            @"isDirectory": @(S_ISDIR(st.st_mode)),
            @"isFile": @(S_ISREG(st.st_mode)),
            @"size": @((double)st.st_size),
            @"mtimeMs": @((double)st.st_mtime * 1000.0)
        };
    };

    ctx[@"__ios7ListFiles"] = ^NSArray *(JSValue *dirVal) {
        NSString *dir = [dirVal toString];
        NSFileManager *fm = [NSFileManager defaultManager];
        NSArray *names = [fm contentsOfDirectoryAtPath:dir error:nil];
        if (!names) return @[];
        NSMutableArray *result = [NSMutableArray arrayWithCapacity:names.count];
        for (NSString *name in names) {
            NSString *full = [dir stringByAppendingPathComponent:name];
            struct stat st;
            if (stat([full UTF8String], &st) != 0) continue;
            [result addObject:@{
                @"name": name,
                @"size": @((double)st.st_size),
                @"mtimeMs": @((double)st.st_mtime * 1000.0),
                @"isDirectory": @(S_ISDIR(st.st_mode))
            }];
        }
        return result;
    };

    ctx[@"__ios7ReadFileBase64"] = ^id(JSValue *pathVal, JSValue *offsetVal, JSValue *lenVal) {
        NSString *p = [pathVal toString];
        NSFileHandle *fh = [NSFileHandle fileHandleForReadingAtPath:p];
        if (!fh) return [NSNull null];
        unsigned long long offset = (unsigned long long)MAX(0.0, [offsetVal toDouble]);
        NSUInteger len = (NSUInteger)MAX(0.0, [lenVal toDouble]);
        [fh seekToFileOffset:offset];
        NSData *data = (len > 0) ? [fh readDataOfLength:len] : [fh readDataToEndOfFile];
        [fh closeFile];
        return [data base64EncodedStringWithOptions:0];
    };

    ctx[@"__ios7WriteFileBase64"] = ^BOOL(JSValue *pathVal, JSValue *b64Val, JSValue *appendVal) {
        NSString *p = [pathVal toString];
        NSData *data = [[NSData alloc] initWithBase64EncodedString:[b64Val toString] options:0];
        if (!p.length || !data) return NO;
        [[NSFileManager defaultManager] createDirectoryAtPath:[p stringByDeletingLastPathComponent]
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:nil];
        if ([appendVal toBool] && [[NSFileManager defaultManager] fileExistsAtPath:p]) {
            NSFileHandle *fh = [NSFileHandle fileHandleForWritingAtPath:p];
            if (!fh) return NO;
            [fh seekToEndOfFile];
            [fh writeData:data];
            [fh closeFile];
            return YES;
        }
        return [data writeToFile:p atomically:YES];
    };

    ctx[@"__ios7Mkdirp"] = ^BOOL(JSValue *pathVal) {
        NSString *p = [pathVal toString];
        if (!p.length) return NO;
        return [[NSFileManager defaultManager] createDirectoryAtPath:p
                                         withIntermediateDirectories:YES
                                                          attributes:nil
                                                               error:nil];
    };

    ctx[@"__ios7DeleteFile"] = ^BOOL(JSValue *pathVal) {
        NSString *p = [pathVal toString];
        if (!p.length) return NO;
        return [[NSFileManager defaultManager] removeItemAtPath:p error:nil];
    };

    ctx[@"__ios7MoveFile"] = ^BOOL(JSValue *srcVal, JSValue *destVal, JSValue *appendVal) {
        NSString *src = [srcVal toString];
        NSString *dst = [destVal toString];
        NSFileManager *fm = [NSFileManager defaultManager];
        if (!src.length || !dst.length || ![fm fileExistsAtPath:src]) return NO;
        [fm createDirectoryAtPath:[dst stringByDeletingLastPathComponent]
      withIntermediateDirectories:YES
                       attributes:nil
                            error:nil];
        if ([appendVal toBool] && [fm fileExistsAtPath:dst]) {
            NSData *chunk = [NSData dataWithContentsOfFile:src];
            NSFileHandle *fh = [NSFileHandle fileHandleForWritingAtPath:dst];
            if (!fh || !chunk) return NO;
            [fh seekToEndOfFile];
            [fh writeData:chunk];
            [fh closeFile];
            [fm removeItemAtPath:src error:nil];
            return YES;
        }
        [fm removeItemAtPath:dst error:nil];
        if (rename([src UTF8String], [dst UTF8String]) == 0) {
            return YES;
        }
        BOOL copied = [fm copyItemAtPath:src toPath:dst error:nil];
        if (copied) [fm removeItemAtPath:src error:nil];
        return copied;
    };

    ctx[@"__ios7HttpStart"] = ^int(JSValue *portVal, JSValue *handlerVal) {
        return [weakSelf startHttpServerOnPort:[portVal toInt32] handler:handlerVal];
    };

    ctx[@"__ios7HttpStop"] = ^{
        [weakSelf stopHttpServer];
    };
}

- (void)startHostWithUserToggle:(BOOL)userToggle {
    [self stopHost];
    self.lastWasUserToggle = userToggle;

    NSString *script = [NSString stringWithContentsOfFile:@APP_MAIN_JS_FILE
                                                 encoding:NSUTF8StringEncoding
                                                    error:nil];
    if (!script.length) {
        [self logMessage:[NSString stringWithFormat:@"Missing JS bundle at %@", @APP_MAIN_JS_FILE]];
        [self syncPublicState:NO];
        return;
    }

    JSContext *ctx = [[JSContext alloc] init];
    self.context = ctx;
    [self installBridgeOnContext:ctx];

    [self logMessage:[NSString stringWithFormat:@"Evaluating %@ (userToggle=%d)", @APP_MAIN_JS_FILE, (int)userToggle]];
    [ctx evaluateScript:script];
    JSValue *startFn = ctx[@"start"];
    if (startFn && ![startFn isUndefined]) {
        [startFn callWithArguments:@[@{ @"isUserToggle": @(userToggle) }]];
    }
    self.running = YES;
    [self syncPublicState:YES];
}

- (void)stopHost {
    for (dispatch_source_t timer in self.timers.allValues) {
        dispatch_source_cancel(timer);
    }
    [self.timers removeAllObjects];

    if (self.context) {
        JSValue *stopFn = self.context[@"stop"];
        if (stopFn && ![stopFn isUndefined]) {
            [stopFn callWithArguments:@[]];
        }
    }
    [self stopHttpServer];
    self.context = nil;
    self.running = NO;
    [self syncPublicState:NO];
}

@end

int main(int argc, char *argv[]) {
    (void)argc;
    (void)argv;
    signal(SIGPIPE, SIG_IGN);

    @autoreleasepool {
        [[NSFileManager defaultManager] createDirectoryAtPath:@APP_DATA_DIR
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:nil];
        [[NSString stringWithFormat:@"%d\n", getpid()] writeToFile:@APP_PID_FILE
                                                        atomically:YES
                                                          encoding:NSUTF8StringEncoding
                                                             error:nil];

        dispatch_queue_t serialQueue = dispatch_queue_create(APP_QUEUE_LABEL, DISPATCH_QUEUE_SERIAL);
        AppDaemon *daemon = [[AppDaemon alloc] initWithQueue:serialQueue];

        int toggleToken = NOTIFY_TOKEN_INVALID;
        int startToken = NOTIFY_TOKEN_INVALID;
        int stopToken = NOTIFY_TOKEN_INVALID;
        int reloadToken = NOTIFY_TOKEN_INVALID;

        notify_register_dispatch(APP_NOTIFY_TOGGLE, &toggleToken, serialQueue, ^(int token) {
            uint64_t state = 0;
            if (notify_get_state(token, &state) == NOTIFY_STATUS_OK) {
                if (state != 0) [daemon startHostWithUserToggle:YES];
                else [daemon stopHost];
            }
        });

        notify_register_dispatch(APP_NOTIFY_START, &startToken, serialQueue, ^(int token) {
            (void)token;
            if (toggleToken != NOTIFY_TOKEN_INVALID) notify_set_state(toggleToken, 1);
            [daemon startHostWithUserToggle:YES];
        });

        notify_register_dispatch(APP_NOTIFY_STOP, &stopToken, serialQueue, ^(int token) {
            (void)token;
            if (toggleToken != NOTIFY_TOKEN_INVALID) notify_set_state(toggleToken, 0);
            [daemon stopHost];
        });

        notify_register_dispatch(APP_NOTIFY_RELOAD, &reloadToken, serialQueue, ^(int token) {
            (void)token;
            if (daemon.running) {
                [daemon logMessage:@"Hot-reloading main.js via Darwin notification"];
                [daemon startHostWithUserToggle:NO];
            }
        });

        // Restore persisted ON/OFF state on boot.
        NSString *diskRaw = [NSString stringWithContentsOfFile:@APP_STATE_FILE
                                                      encoding:NSUTF8StringEncoding
                                                         error:nil];
        BOOL bootOn = diskRaw &&
            [[diskRaw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] isEqualToString:@"1"];
        if (bootOn) {
            dispatch_async(serialQueue, ^{
                [daemon startHostWithUserToggle:NO];
            });
        } else {
            [daemon syncPublicState:NO];
        }

        dispatch_main();
    }
    return 0;
}
