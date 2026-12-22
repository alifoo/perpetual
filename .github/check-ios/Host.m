// The empty app Xcode asks for, with a page that says where it is told a finger is (testWhere).
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

@interface Host : UIResponder <UIApplicationDelegate>
@property(strong, nonatomic) UIWindow *window;
@end
@implementation Host
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
  self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
  UIViewController *all = [UIViewController new];
  WKWebView *web = [[WKWebView alloc] initWithFrame:self.window.bounds];
  all.view = web;
  self.window.rootViewController = all;
  [self.window makeKeyAndVisible];
  [web loadHTMLString:@"<meta name=viewport content='width=device-width'><body style='touch-action:none;height:600px;font-size:9px'><p id=p>pointer<p id=t>touch<p id=s>screen<script>"
                       "const add=(i,x,y)=>{document.getElementById(i).textContent+=' '+x+','+y};"
                       "addEventListener('pointermove',e=>{add('p',e.clientX,e.clientY);add('s',e.screenX,e.screenY)});"
                       "addEventListener('touchmove',e=>{e.preventDefault();add('t',e.touches[0].clientX,e.touches[0].clientY)},{passive:false});"
                       "</script>"
              baseURL:nil];
  return YES;
}
@end

int main(int argc, char *argv[]) {
  @autoreleasepool {
    return UIApplicationMain(argc, argv, nil, @"Host");
  }
}
