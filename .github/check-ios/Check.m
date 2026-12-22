// Uses the app on a simulated iPhone the way a person does: writes with a finger, opens the files,
// turns the phone, types, closes and opens it again. Run by ios.yml.
//
// NOTES is the app's folder of notes on this computer and OUT is where the pictures go.

#import <XCTest/XCTest.h>

// XCTest draws only straight lines. These, which it has inside, draw letters.
@interface XCPointerEventPath : NSObject
- (instancetype)initForTouchAtPoint:(CGPoint)point offset:(NSTimeInterval)offset;
- (void)moveToPoint:(CGPoint)point atOffset:(NSTimeInterval)offset;
- (void)liftUpAtOffset:(NSTimeInterval)offset;
@end
@interface XCSynthesizedEventRecord : NSObject
- (instancetype)initWithName:(NSString *)name interfaceOrientation:(UIInterfaceOrientation)orientation;
- (void)addPointerEventPath:(XCPointerEventPath *)path;
- (BOOL)synthesizeWithError:(NSError **)error;
@end

static const CGFloat PAGE_W = 820, ROW_H = 56;

@interface Check : XCTestCase
@property XCUIApplication *app;
@property NSString *notes, *out;
@end

@implementation Check

- (void)setUp {
  self.continueAfterFailure = YES;
  NSDictionary *env = NSProcessInfo.processInfo.environment;
  self.notes = env[@"NOTES"];
  self.out = env[@"OUT"];
  self.app = [[XCUIApplication alloc] initWithBundleIdentifier:@"app.tryperpetual"];
}

- (void)picture:(NSString *)name {
  NSString *file = [self.out stringByAppendingPathComponent:[name stringByAppendingString:@".png"]];
  [XCUIScreen.mainScreen.screenshot.PNGRepresentation writeToFile:file atomically:YES];
}

- (BOOL)check:(BOOL)ok what:(NSString *)what {
  NSLog(@"CHECK %@ %@", ok ? @"ok    " : @"FAILED", what);
  if (!ok) {
    [self picture:[@"failed-" stringByAppendingString:[what stringByReplacingOccurrencesOfString:@"/" withString:@"-"]]];
    XCTFail(@"%@", what);
  }
  return ok;
}

- (BOOL)wait:(NSString *)what seconds:(NSTimeInterval)seconds until:(BOOL (^)(void))done {
  NSDate *start = NSDate.date;
  while (-start.timeIntervalSinceNow < seconds) {
    if (done()) {
      NSLog(@"CHECK ok     %@ (%.1f s)", what, -start.timeIntervalSinceNow);
      return YES;
    }
    [NSThread sleepForTimeInterval:0.3];
  }
  NSLog(@"SCREEN %@", self.app.debugDescription);
  return [self check:NO what:what];
}

/// The first thing on the screen whose name starts so.
- (XCUIElement *)find:(NSString *)name {
  NSPredicate *named = [NSPredicate predicateWithFormat:@"label BEGINSWITH %@", name];
  for (XCUIElement *e in [[self.app descendantsMatchingType:XCUIElementTypeAny] matchingPredicate:named].allElementsBoundByIndex)
    // Something not laid out yet has no place on the screen, and asking whether it can be touched ends the check.
    if (!CGRectIsEmpty(e.frame) && CGRectIntersectsRect(e.frame, self.app.frame) && e.hittable) return e;
  return nil;
}

- (XCUIElement *)tap:(NSString *)name {
  __block XCUIElement *e;
  [self wait:[NSString stringWithFormat:@"“%@” on the screen", name] seconds:20 until:^{ return (BOOL)((e = [self find:name]) != nil); }];
  [e tap];
  return e;
}

- (void)touch:(CGPoint)p {
  [[[self.app coordinateWithNormalizedOffset:CGVectorMake(0, 0)] coordinateWithOffset:CGVectorMake(p.x, p.y)] tap];
}

- (NSString *)note:(NSString *)name {
  NSString *file = [self.notes stringByAppendingPathComponent:name];
  return [NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil] ?: @"";
}

/// Writes a row of features.json on the page, twice its size, with a finger.
- (void)write:(NSUInteger)row page:(CGRect)page rowsDown:(CGFloat)down {
  NSURL *url = [[NSBundle bundleForClass:Check.class] URLForResource:@"features" withExtension:@"json"];
  id all = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfURL:url] options:0 error:nil];
  NSDictionary *data = ([all isKindOfClass:NSDictionary.class] ? all[@"rows"] : all)[row];
  CGFloat k = page.size.width / PAGE_W, left = 40, base = [data[@"baseline"] doubleValue];
  NSDate *start = NSDate.date;
  for (NSArray<NSNumber *> *s in data[@"strokes"]) {
    XCPointerEventPath *path;
    NSTimeInterval at = 0;
    // As fast as a person: the iPhone tells of a finger once per frame, and the simulator has few.
    for (NSUInteger i = 0; i + 1 < s.count; i += 4, at += 0.05) {
      CGPoint p = CGPointMake(page.origin.x + (left + (s[i].doubleValue - left) * 2) * k,
                              page.origin.y + (base + (s[i + 1].doubleValue - base) * 2 + down * ROW_H) * k);
      if (path) [path moveToPoint:p atOffset:at];
      else path = [[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:p offset:0];
    }
    [path liftUpAtOffset:at];
    XCSynthesizedEventRecord *record = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"stroke" interfaceOrientation:UIInterfaceOrientationPortrait];
    [record addPointerEventPath:path];
    NSError *error;
    if (![record synthesizeWithError:&error]) NSLog(@"CHECK FAILED a stroke: %@", error);
  }
  NSLog(@"wrote “%@” in %.1f s", data[@"text"], -start.timeIntervalSinceNow);
}

- (void)testUse {
  XCUIDevice.sharedDevice.orientation = UIDeviceOrientationPortrait;
  [self.app launch];
  if (![self wait:@"the app to open" seconds:90 until:^{ return (BOOL)([self find:@"New note"] != nil); }]) return;
  [self picture:@"1-open"];
  CGSize screen = self.app.frame.size;
  NSLog(@"the screen is %.0f x %.0f", screen.width, screen.height);

  // A page, written with a finger.
  [self tap:@"New note"];
  __block XCUIElement *page;
  [self wait:@"a page to write on" seconds:20 until:^{ return (BOOL)((page = [self find:@"Handwriting page"]) != nil); }];
  [self picture:@"2-page"];
  if (page) {
    CGRect at = page.frame;
    [self check:at.origin.x <= 0 && at.size.width >= screen.width what:@"the page from edge to edge"];
    [self write:0 page:at rowsDown:0];
    [self wait:@"“amor” in the note's file" seconds:40 until:^{ return [[self note:@"Untitled.md"] containsString:@"amor"]; }];
    [self picture:@"3-amor"];
    [self write:1 page:at rowsDown:2];
    [self wait:@"“reunião às 10h” in the note's file" seconds:40 until:^{ return [[self note:@"Untitled.md"] containsString:@"reunião às 10h"]; }];
    [self picture:@"4-reuniao"];
    NSLog(@"the note says: %@", [self note:@"Untitled.md"]);
  }

  // The files over the note, and a long press on one.
  [self tap:@"Sidebar"];
  [self wait:@"the files open" seconds:10 until:^{ return (BOOL)([self find:@"New folder"] != nil); }];
  [self picture:@"5-files"];
  XCUIElement *file = [self find:@"Untitled"];
  if (file) {
    [file pressForDuration:0.9];
    [self wait:@"a long press to open the note's menu" seconds:10 until:^{ return (BOOL)([self find:@"Rename"] != nil); }];
    [self picture:@"6-menu"];
    [self touch:CGPointMake(screen.width - 12, screen.height / 2)];
    [NSThread sleepForTimeInterval:1];
    [self check:[self find:@"Rename"] == nil && [self find:@"New folder"] != nil what:@"a touch outside closes only the menu"];
  }
  XCUIElement *settings = [self find:@"Settings"];
  [self check:settings && fabs(CGRectGetMaxY(settings.frame) - screen.height) < 50 what:[NSString stringWithFormat:@"the files down to the edge of the screen (%.0f)", CGRectGetMaxY(settings.frame)]];

  // The keyboard over the files.
  NSPredicate *fields = [NSPredicate predicateWithFormat:@"elementType IN %@", @[ @(XCUIElementTypeSearchField), @(XCUIElementTypeTextField) ]];
  XCUIElement *filter = [[self.app descendantsMatchingType:XCUIElementTypeAny] matchingPredicate:fields].firstMatch;
  if ([self check:filter.exists what:@"the filter of the files"]) {
    [filter tap];
    [NSThread sleepForTimeInterval:1.5];
    [self picture:@"7-keyboard"];
    [filter typeText:@"Unti\n"];
    [NSThread sleepForTimeInterval:1];
    [self picture:@"7b-typed"];
  }
  NSString *written = [self note:@"Untitled.md"];
  [self touch:CGPointMake(screen.width - 12, screen.height / 2)];
  [self wait:@"a touch outside to close the files" seconds:10 until:^{ return (BOOL)([self find:@"New folder"] == nil); }];

  [NSThread sleepForTimeInterval:2];
  [self check:[written isEqualToString:[self note:@"Untitled.md"]] what:@"and it wrote nothing"];

  // Lying down and back.
  XCUIDevice.sharedDevice.orientation = UIDeviceOrientationLandscapeLeft;
  [NSThread sleepForTimeInterval:2.5];
  [self picture:@"8-lying"];
  [self check:[self find:@"More options"] != nil what:@"lying down, the bar is on the screen"];
  XCUIDevice.sharedDevice.orientation = UIDeviceOrientationPortrait;
  [NSThread sleepForTimeInterval:2.5];

  // Settings on the whole screen.
  [self tap:@"Sidebar"];
  [self tap:@"Settings"];
  [NSThread sleepForTimeInterval:1];
  [self picture:@"9-settings"];

  // The note is still there when the app is opened again.
  NSString *before = [self note:@"Untitled.md"];
  [self.app terminate];
  [self.app launch];
  [self wait:@"the app to open again on the page" seconds:60 until:^{ return (BOOL)([self find:@"Handwriting page"] != nil); }];
  [NSThread sleepForTimeInterval:2];
  [self picture:@"10-again"];
  [self check:before.length && [before isEqualToString:[self note:@"Untitled.md"]] what:@"the note the same"];
}

/// Not a check: says how exactly this iPhone tells a page where a finger is.
- (void)testWhere {
  XCUIApplication *host = [[XCUIApplication alloc] init];
  [host launch];
  [host.webViews.firstMatch waitForExistenceWithTimeout:20];
  [NSThread sleepForTimeInterval:2];
  XCPointerEventPath *path = [[NSClassFromString(@"XCPointerEventPath") alloc] initForTouchAtPoint:CGPointMake(100.3, 300.3) offset:0];
  for (int i = 1; i < 12; i++) [path moveToPoint:CGPointMake(100.3 + i * 3.37, 300.3 + i * 2.21) atOffset:i * 0.05];
  [path liftUpAtOffset:0.6];
  XCSynthesizedEventRecord *record = [[NSClassFromString(@"XCSynthesizedEventRecord") alloc] initWithName:@"stroke" interfaceOrientation:UIInterfaceOrientationPortrait];
  [record addPointerEventPath:path];
  [record synthesizeWithError:nil];
  [NSThread sleepForTimeInterval:1];
  for (XCUIElement *e in host.webViews.firstMatch.staticTexts.allElementsBoundByIndex) NSLog(@"WHERE %@", e.label);
}

@end
