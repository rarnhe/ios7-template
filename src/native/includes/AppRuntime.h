#ifndef APP_RUNTIME_H
#define APP_RUNTIME_H

#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <dlfcn.h>

/**
 * Zero-private-header runtime reflection helpers for iOS 7.
 * Resolves private framework symbols via dlopen/dlsym and invokes ObjC selectors
 * via explicit IMP function-pointer casts without ARC performSelector warnings.
 */
static inline void *AppResolveSymbol(const char *frameworkPath, const char *symbolName) {
    if (!symbolName) return NULL;
    void *handle = frameworkPath ? dlopen(frameworkPath, RTLD_LAZY | RTLD_NOLOAD) : RTLD_DEFAULT;
    if (!handle && frameworkPath) {
        handle = dlopen(frameworkPath, RTLD_LAZY);
    }
    return handle ? dlsym(handle, symbolName) : NULL;
}

static inline NSString *AppResolveNSStringConstant(const char *frameworkPath, const char *symbolName) {
    void *sym = AppResolveSymbol(frameworkPath, symbolName);
    if (!sym) return nil;
    return *(__unsafe_unretained NSString **)sym;
}

static inline void AppInvokeVoid0(id target, NSString *selectorName) {
    if (!target || !selectorName) return;
    SEL sel = NSSelectorFromString(selectorName);
    if (![target respondsToSelector:sel]) return;
    IMP imp = [target methodForSelector:sel];
    void (*fn)(id, SEL) = (void (*)(id, SEL))imp;
    fn(target, sel);
}

static inline void AppInvokeVoid1Obj(id target, NSString *selectorName, id arg1) {
    if (!target || !selectorName) return;
    SEL sel = NSSelectorFromString(selectorName);
    if (![target respondsToSelector:sel]) return;
    IMP imp = [target methodForSelector:sel];
    void (*fn)(id, SEL, id) = (void (*)(id, SEL, id))imp;
    fn(target, sel, arg1);
}

static inline id AppInvokeId0(id target, NSString *selectorName) {
    if (!target || !selectorName) return nil;
    SEL sel = NSSelectorFromString(selectorName);
    if (![target respondsToSelector:sel]) return nil;
    IMP imp = [target methodForSelector:sel];
    id (*fn)(id, SEL) = (id (*)(id, SEL))imp;
    return fn(target, sel);
}

#endif
