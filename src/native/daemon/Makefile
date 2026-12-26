# AUTO-GENERATED from app.manifest.json by scripts/sync-manifest.ts.
# IMPORTANT: LaunchDaemon MUST NOT link UIKit.
TARGET := iphone:clang:11.4:7.0
ARCHS := arm64

include $(THEOS)/makefiles/common.mk

TOOL_NAME = appshelld
appshelld_FILES = main.m
appshelld_FRAMEWORKS = Foundation JavaScriptCore
appshelld_CFLAGS = -fobjc-arc -fno-objc-exceptions -fno-exceptions -fno-threadsafe-statics -I../includes -Wno-expansion-to-defined -Wno-deprecated-declarations
appshelld_LDFLAGS = -Wl,-sectcreate,__TEXT,__info_plist,Info.plist
appshelld_CODESIGN_FLAGS = -Sentitlements.plist

include $(THEOS_MAKE_PATH)/tool.mk
